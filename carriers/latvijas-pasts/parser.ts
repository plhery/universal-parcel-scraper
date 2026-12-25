import { DateTime } from 'luxon';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, countryTimeZone, isoTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { latvijasPastsStage } from './status.js';

export const PROVIDER = 'Latvijas Pasts';
// A long history is a few kilobytes.
export const LATVIJAS_PASTS_MAX_BYTES = 256_000;

const MAX_ROWS = 500;
const MAX_EVENTS = 100;
const HOME_ZONE = 'Europe/Riga';
// Its own offices number their events; items it carries for shops through a transit location name them.
const CODE = /^(?:\d{1,6}|EVENT_[A-Z][A-Z_]{0,58})$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.\d{1,6})?$/;
// The notices the English tracker gives instead of a history.
const NOT_FOUND = 'No information received on the tracking of the postal item. Please, try again!';
const MALFORMED = 'Postal item number entered incorrectly. Please check it and enter it again.';
// Given for an item the tracker does not show, which other posts' trackers and the providers can still follow.
const UNAVAILABLE = 'Postal item specified is not available';
// An office without an English name comes back as the company's own name, and the shop's data as an import from the
// customer portal: neither is a place.
const NO_PLACE = /^(?:(?:latvijas )?pasts|data import from mans pasts)$/i;
// "Item arrived at office of exchange" and "Item sent abroad", which a foreign post's events name by its country.
const EXCHANGE_ARRIVAL = '30';
const SENT_ABROAD = '8';
// An office's postcode, which the Latvian names carry.
const POSTCODE = /,?\s*\b(LV-?\d{4})\b/i;
// A post office's code is its postcode, and LV-10 is Riga, whose offices go by their quarter's name alone ("Customer
// centre: Damme"), which the map finds in another country or not at all.
const RIGA_OFFICE = /^LV10\d{2}$/;
const NAMED_BY_QUARTER = /^Customer centre: (?!.*\bR[iī]ga)/iu;

/** Latvijas Pasts tracks UPU S10 items, its own and those it delivers for other posts. */
export function normalizeLatvijasPastsNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Latvijas Pasts tracks S10 item codes');
}

/** The scan's clock ("2026-03-04 09:15:00.000") as a wall clock. It carries no offset. */
function wallClock(value: unknown): string | null {
  const match = typeof value === 'string' ? CLOCK.exec(value.trim()) : null;
  if (!match) return null;
  // UTC only checks the calendar fields. No offset is assigned.
  const parsed = DateTime.fromFormat(`${match[1]} ${match[2]}`, 'yyyy-MM-dd HH:mm:ss', { zone: 'UTC' });
  return parsed.isValid ? parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") : null;
}

/**
 * When the scan happened. A Latvian office's scan is on Riga's clock and a
 * foreign post's on its country's, when that country keeps a single clock;
 * otherwise, and when the wall clock is ambiguous at a change of summer time,
 * it stays a local time.
 */
function clockOf(wall: string, zone: string | null): { time: string } | { local_time: string } {
  if (zone && DateTime.fromISO(wall, { zone }).getPossibleOffsets().length === 1) {
    const placed = isoTime(wall, zone);
    if (placed?.iso.startsWith(wall)) return { time: placed.iso };
  }
  return { local_time: wall };
}

/** The office the scan names, with its town where its code gives it and its postcode last, else the country a foreign post's event comes from. */
function placeOf(row: Record<string, unknown>): { name: string; office: boolean } {
  const written = clean(row.office, 200);
  const office = written.replace(POSTCODE, '').replace(/^,\s*/, '').trim();
  const postcode = POSTCODE.exec(written)?.[1];
  if (office) {
    const town = RIGA_OFFICE.test(cleanScalar(row.office_code, 20)) && NAMED_BY_QUARTER.test(office) ? 'Rīga' : '';
    return { name: NO_PLACE.test(office) ? '' : [office, town, postcode].filter(Boolean).join(', '), office: true };
  }
  return { name: clean(row.country, 100), office: false };
}

/** The scan's wording, then why a delivery failed and what the office does with the item, as the tracker's page lists them. */
function wordsOf(row: Record<string, unknown>): string {
  const event = clean(row.event, 300);
  const more = [row.non_delivery_reason, row.non_delivery_action].map(value => clean(value, 160))
    .filter((value, index, all) => value && value !== event && all.indexOf(value) === index);
  return event && more.length ? `${event}: ${more.join('. ')}` : event;
}

interface Scan {
  readonly event: CarrierEvent;
  readonly wall: string;
  readonly office: boolean;
  /** The code beside a foreign post's country, for a name nothing else reads. */
  readonly country: string | null;
  readonly group: number;
  readonly index: number;
}

/**
 * The tracker's reply for one item: its scans newest first, each with an event
 * code, wording, the reason of a failed delivery, a wall clock and the office,
 * or the country of a foreign post's event, or a notice instead. The reply does
 * not repeat the number; it answers for the one number the request names.
 */
export function parseLatvijasPasts(payload: unknown, rawNumber: string): CarrierResult {
  const issuer = normalizeLatvijasPastsNumber(rawNumber).slice(-2);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'Latvijas Pasts did not return an item');
  // The tracker shows the history when there is one, else the notice.
  if (!Object.hasOwn(payload, 'data')) {
    if (typeof payload.info !== 'string') throw new SchemaError(PROVIDER, 'Latvijas Pasts returned neither a history nor a notice');
    const notice = clean(payload.info, 300);
    if (notice === NOT_FOUND) throw new NotFoundError(PROVIDER);
    if (notice === MALFORMED) throw new InvalidInputError(PROVIDER, 'Latvijas Pasts does not accept this item code', { reason: 'wrong_number' });
    if (notice === UNAVAILABLE) throw new IndeterminateError(PROVIDER, 'Latvijas Pasts does not show this item', { reason: 'portal_not_found' });
    throw new IndeterminateError(PROVIDER, 'Latvijas Pasts returned a notice instead of the item history');
  }
  const rows = payload.data;
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Latvijas Pasts returned an invalid item history');

  const scans: Scan[] = [];
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Latvijas Pasts returned an invalid scan');
    const code = cleanScalar(row.event_code, 64);
    const time = wallClock(row.event_timestamp);
    if (!CODE.test(code) || !time) throw new SchemaError(PROVIDER, 'Latvijas Pasts returned a scan without a code or clock');
    const place = placeOf(row);
    const zone = place.office ? HOME_ZONE : countryTimeZone(place.name);
    const event: CarrierEvent = { ...clockOf(time, zone), description: wordsOf(row) || code, provider_code: code,
      ...(place.name ? { location: place.name } : {}) };
    // A foreign post's event can come twice.
    const identity = JSON.stringify(event);
    if (seen.has(identity)) return;
    seen.add(identity);
    const group = Number(row.event_group_sequence_number);
    scans.push({ event, wall: time, office: place.office, country: countryCode(cleanScalar(row.country_code, 2)),
      group: Number.isInteger(group) ? group : 0, index });
  });
  if (!scans.length) throw new IndeterminateError(PROVIDER, 'Latvijas Pasts returned no scans');
  // Newest first. Scans at the same second follow the tracker's progress
  // groups, from created to delivered, then the reply's order.
  scans.sort((left, right) => (right.wall > left.wall ? 1
    : right.wall < left.wall ? -1 : right.group - left.group || left.index - right.index));
  const events = scans.map(({ event }) => event);
  for (const event of events) {
    const classified = latvijasPastsStage(event.provider_code!, event.description!);
    if (classified) Object.assign(event, { stage: classified.stage, stage_source: classified.source });
  }
  // An unsuccessful delivery (36) at the second of a redirection's relabelling (1127) records the
  // redirection, not a round: the item goes on to its new address.
  const relabelled = new Set(scans.filter(({ event }) => event.provider_code === '1127').map(({ wall }) => wall));
  for (const { event, wall } of scans) {
    if (event.provider_code === '36' && relabelled.has(wall)) Object.assign(event, { stage: 'in_transit', stage_source: 'carrier_map' });
  }

  const latest = events[0]!;
  const stage = latest.stage as Stage | undefined;
  // The Latvian office an item waits at is its pickup point. A delivered item
  // was collected there when it waited there last before the delivery.
  const waiting = stage === 'ready_for_pickup' ? scans[0]
    : stage === 'delivered' && lastMovement(events.slice(1)) === 'ready_for_pickup'
      ? scans.slice(1).find(scan => scan.event.stage === 'ready_for_pickup') : undefined;
  const point = waiting?.office ? waiting.event.location ?? '' : '';
  // The country whose office of exchange took the item in last, unless that one sent it on abroad. The issuer's own
  // is where it left from.
  const country = (scan: Scan) => scan.office ? 'LV' : countryCode(scan.event.location ?? '') ?? scan.country;
  const reached = scans.find(scan => [EXCHANGE_ARRIVAL, SENT_ABROAD].includes(scan.event.provider_code!) && ![null, issuer].includes(country(scan)));
  const destination = reached?.event.provider_code === EXCHANGE_ARRIVAL ? country(reached) : null;

  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: latest.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.time ? {} : { last_update_local: latest.local_time! }),
    expected_delivery: null,
    ...(stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(destination ? { destination_country: destination } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
