/**
 * Timestamp parsing with an explicit timezone policy.
 *
 * Providers disagree about time: some send offsets, some send naive wall-clock
 * strings in a known zone, some send epoch milliseconds, some only a calendar
 * day. Each helper below implements one policy and documents its limits so an
 * adapter states which one applies instead of re-implementing the parsing.
 * Every helper returns `null` rather than guessing a zone. A wall time the
 * clocks repeat when they go back reads as its first occurrence.
 */
import { DateTime } from 'luxon';
import { clean } from '../transport/text.js';
import { looseFormat } from './fields.js';
import { countryZones } from './zones.js';

export { calendarDay } from './day.js';
export {
  canadaProvinceTimeZone, countryCode, countryTimeZone, postalOfficeZone, regionHasTown, timeZoneCountry, townKey, usStateTimeZone, usZipState,
} from './zones.js';

export interface ParsedTime {
  /** ISO 8601 with the source offset preserved and no milliseconds. */
  iso: string;
  /** Epoch milliseconds, for ordering. */
  timestamp: number;
}

export const EXPLICIT_OFFSET_PATTERN = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * A wall-clock reading settled on the first of the two instants it names when
 * the clocks go back, so the repeated hour reads the same in every season:
 * Luxon otherwise picks by the offset the zone has when the code runs. Any
 * other reading is returned as it is. Pass a time parsed from a wall clock,
 * never an instant shown in a zone, whose second occurrence is no guess.
 */
export function firstOccurrence<Time extends DateTime>(wall: Time): Time {
  return wall.getPossibleOffsets().reduce((first, other) => (other.toMillis() < first.toMillis() ? other : first));
}

function fromDateTime(parsed: DateTime): ParsedTime | null {
  const iso = parsed.isValid ? parsed.toISO({ suppressMilliseconds: true }) : null;
  return iso ? { iso, timestamp: parsed.toMillis() } : null;
}

/**
 * ISO strings that carry their own offset. Use for cross-border lanes where
 * stamping a zone would be wrong; offset-less values are rejected.
 */
export function explicitOffsetTime(value: unknown, maxLength = 64): ParsedTime | null {
  const raw = clean(value, maxLength);
  if (!raw || !EXPLICIT_OFFSET_PATTERN.test(raw)) return null;
  return fromDateTime(DateTime.fromISO(raw, { setZone: true }));
}

/**
 * Naive wall-clock strings in one known zone. Use when the provider documents
 * (or live checks show) a single backend zone; note regional caveats in the
 * adapter. The format's `dd`, `MM`, `HH` and `hh` also take one digit.
 */
export function zonedTime(
  value: unknown,
  format: string,
  zone: string,
  options: { locale?: string; maxLength?: number } = {},
): ParsedTime | null {
  const raw = clean(value, options.maxLength ?? 64);
  if (!raw) return null;
  return fromDateTime(firstOccurrence(DateTime.fromFormat(raw, looseFormat(format), { zone, locale: options.locale })));
}

/** ISO strings that may or may not carry an offset; offset-less values are read in `zone`. */
export function isoTime(value: unknown, zone: string, maxLength = 64): ParsedTime | null {
  const raw = clean(value, maxLength);
  if (!raw) return null;
  const parsed = EXPLICIT_OFFSET_PATTERN.test(raw)
    ? DateTime.fromISO(raw, { setZone: true })
    : firstOccurrence(DateTime.fromISO(raw, { zone }));
  return fromDateTime(parsed);
}

/** The digits of a labeled instant read in UTC, or of an offset-less value as given. */
function labeledDigits(value: unknown, maxLength: number): DateTime | null {
  const raw = clean(value, maxLength);
  if (!raw) return null;
  const labeled = EXPLICIT_OFFSET_PATTERN.test(raw)
    ? DateTime.fromISO(raw, { setZone: true }).toUTC()
    : DateTime.fromISO(raw, { zone: 'utc' });
  return labeled.isValid ? labeled : null;
}

/**
 * Wall-clock times a provider labels as UTC (or with an offset of its own)
 * although they are the scan's local time: ParcelsApp and PostNL do this. The
 * digits of the labeled instant, read in UTC, are re-read in `zone`.
 * Offset-less values are read in `zone` directly.
 */
export function mislabeledLocalTime(value: unknown, zone: string, maxLength = 64): ParsedTime | null {
  const labeled = labeledDigits(value, maxLength);
  if (!labeled) return null;
  const { year, month, day, hour, minute, second, millisecond } = labeled;
  return fromDateTime(firstOccurrence(DateTime.fromObject({ year, month, day, hour, minute, second, millisecond }, { zone })));
}

/** The wall clock `mislabeledLocalTime` re-reads, as an offset-less ISO string. */
export function mislabeledWallTime(value: unknown, maxLength = 64): string | null {
  return labeledDigits(value, maxLength)?.toISO({ includeOffset: false }) ?? null;
}

/**
 * One zone for several that keep the same clock at `wallIso`, an offset-less
 * wall time: the first zone when every zone reads it as the same instant.
 * Null when none is given, a zone or the time is invalid, the time carries an
 * offset (every zone would agree), or the zones disagree at that moment, as
 * Zurich and London always do.
 */
export function sharedClockZone(zones: readonly string[], wallIso: string): string | null {
  if (!zones.length || EXPLICIT_OFFSET_PATTERN.test(wallIso)) return null;
  const instants = zones.map((zone) => firstOccurrence(DateTime.fromISO(wallIso, { zone })));
  const first = instants[0]!.toMillis();
  return instants.every((instant) => instant.isValid && instant.toMillis() === first) ? zones[0]! : null;
}

/** A scan's instant when the feed states it, else the readings its clock may have, likeliest first. */
export interface FeedClock {
  known?: ParsedTime | null;
  guesses?: readonly (ParsedTime | null)[];
}

// Some scanners run early; the host flags a scan only past the same hour.
const CLOCK_SKEW_MS = 3_600_000;

/**
 * Settles guessed clocks against the feed itself, given newest first. A guess
 * stands only if it is not after the lookup (`readAt`, give or take an hour of
 * skew) and keeps the feed's order: not after the nearest newer scan with a
 * known instant, not before the nearest older one. Each scan gets its known
 * instant or its first guess that stands; null when none does.
 */
export function settleGuessedClocks(scans: readonly FeedClock[], readAt: number): (ParsedTime | null)[] {
  const known = scans.map((scan) => scan.known ?? null);
  const nearest = (from: number, step: number): number | undefined => {
    for (let index = from; index >= 0 && index < known.length; index += step) {
      if (known[index]) return known[index]!.timestamp;
    }
    return undefined;
  };
  return scans.map((scan, index) => {
    if (scan.known) return scan.known;
    const newer = nearest(index - 1, -1);
    const older = nearest(index + 1, 1);
    return scan.guesses?.find((guess): guess is ParsedTime => Boolean(guess)
      && guess!.timestamp <= readAt + CLOCK_SKEW_MS
      && (newer === undefined || guess!.timestamp <= newer)
      && (older === undefined || guess!.timestamp >= older)) ?? null;
  });
}

/**
 * Whether a country's clocks show a UTC offset ("+08:00") in winter or summer:
 * the United States' by its states' zones, another country's by its one zone.
 * Null for an offset it cannot read or a country on several clocks it does not know.
 */
export function countryKeepsOffset(country: unknown, offset: string): boolean | null {
  const zones = countryZones(country);
  const parts = /^([+-])(\d{2}):(\d{2})$/.exec(offset);
  if (!zones.length || !parts) return null;
  const minutes = (parts[1] === '-' ? -1 : 1) * (Number(parts[2]) * 60 + Number(parts[3]));
  const { year } = DateTime.utc();
  return zones.some((zone) => [1, 7].some((month) => DateTime.fromObject({ year, month, day: 1 }, { zone }).offset === minutes));
}

/** Epoch milliseconds (numbers or numeric strings); zero and negatives are rejected. */
export function epochMillisTime(value: unknown): ParsedTime | null {
  const millis = typeof value === 'number' ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(millis) || millis <= 0) return null;
  return fromDateTime(DateTime.fromMillis(millis, { zone: 'utc' }));
}

/** Epoch seconds, same rules as `epochMillisTime`. */
export function epochSecondsTime(value: unknown): ParsedTime | null {
  const seconds = typeof value === 'number' ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return epochMillisTime(seconds * 1000);
}
