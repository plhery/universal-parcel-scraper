/**
 * Scan Global Logistics' public tracker at tracking.scangl.com. The page asks
 * `tracking-api.scangl.com/api/bookings?searchText=<text>&pageNumber=1&pageSize=10`, which answers
 * `{result: {totalCount, results}, errors}` with the bookings whose numbers contain the text. The page opens the booking
 * whose SGL shipment number (`header.backboneRef`) is the text, or the only one listed. It draws the booking's
 * milestones (`milestones.allMilestones`: `milestoneName`, `location.actualName`, `time.actualLocal`, `time.actualUtc`,
 * `containerNo`), one row for each name, place and instant, ordered by `actualUtc`, and shows `actualLocal`'s wall
 * clock, else the UTC one. A text no booking contains leaves `results` empty. Too short a text, or one in too many
 * bookings, is refused with an error code (`MinimumLengthValidator`, `ErrorTooManyRecords`).
 *
 * The booking's routing ETA is its arrival at the destination port or airport, not a delivery estimate, and is not
 * read; nor are its containers, vessel or flight, master number and the page's status word. Of its goods, the weight is.
 */
import { DateTime, FixedOffsetZone } from 'luxon';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Scan Global Logistics';
export const SCAN_GLOBAL_MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 500;
const MAX_BOOKINGS = 50;
// Shipment numbers seen are three letters and eight digits, SGL and ten digits, or two groups of five digits joined by
// a hyphen. The service takes five characters or more; taken here as 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-03-02T13:17:00+00:00": the service writes both clocks so, the local one with a zero offset it does not mean.
const CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)(?:\.\d{1,7})?(Z|[+-]\d{2}:?\d{2})?$/;

// Milestones whose stage the shared wording rules miss or misread, as the service words them: the booking and the empty
// container sent to the shipper come before the cargo, and a full container's gate-in at the origin terminal hands it
// over. Gate moves at the destination and a rollover to a later sailing keep it moving.
const STAGES: ReadonlyMap<string, Stage> = new Map([
  ['BOOKING RECEIVED', 'registered'],
  ['TRANSPORT ORDER SUBMITTED TO SGL', 'registered'],
  ['EMPTY EQUIPMENT DISPATCHED', 'registered'],
  ['GATE-IN ORIGIN', 'accepted'],
  ['GATE-IN DESTINATION', 'in_transit'],
  ['GATE-OUT DESTINATION', 'in_transit'],
  ['ROLLOVER', 'in_transit'],
]);
const STATUS_MAP: CarrierStatusMap = { stage: (_code, wording) => STAGES.get(wording.toUpperCase()), gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** A booking number, upper case and without spaces. */
export function normalizeScanGlobalNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} booking numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A milestone's stage: the carrier's wording first, then the shared rules. */
export function scanGlobalStage(wording: string): { stage: Stage; source: string } | undefined {
  const own = STAGES.get(clean(wording, 200).toUpperCase());
  if (own) return { stage: own, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? undefined : { stage: worded.stage, source: worded.source };
}

/** A clock's date and time, and its offset when it has one. */
function clockOf(value: unknown): { wall: string; offset?: string } | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  return { wall: match[1]!.length === 16 ? `${match[1]}:00` : match[1]!, ...(match[2] ? { offset: match[2] } : {}) };
}

/**
 * A milestone's instant, on its local clock where the two clocks the service gives differ by a whole offset, else in
 * UTC. Null without an actual UTC clock: the page orders the rows by it, and a planned milestone has none.
 */
function instantOf(time: Record<string, unknown>): string | null {
  if (time.actualUtc === null || time.actualUtc === undefined || time.actualUtc === '') return null;
  const utc = clockOf(time.actualUtc);
  const instant = utc && DateTime.fromISO(`${utc.wall}${utc.offset ?? 'Z'}`, { setZone: true });
  if (!instant?.isValid) return invalid(`${PROVIDER} returned an invalid milestone time`);
  const local = clockOf(time.actualLocal);
  const wall = local && DateTime.fromISO(local.wall, { zone: 'utc' });
  const minutes = wall?.isValid ? Math.round((wall.toMillis() - instant.toMillis()) / 60_000) : NaN;
  const zone = Number.isInteger(minutes) && Math.abs(minutes) <= 14 * 60 && minutes % 15 === 0 ? FixedOffsetZone.instance(minutes) : FixedOffsetZone.utcInstance;
  return instant.setZone(zone).toISO({ suppressMilliseconds: true })!;
}

/** A milestone's place as the page names it, with its country. */
function placeOf(location: unknown): string {
  if (!isRecord(location)) return '';
  const name = text(location.actualName, 120);
  const country = countryCode(text(location.actualCountryCode, 2));
  if (!name) return '';
  return country && !name.toUpperCase().endsWith(`, ${country}`) ? `${name}, ${country}` : name;
}

/** The booking the page opens for the number: the one whose shipment or house number it is. */
function bookingFor(results: readonly unknown[], number: string): Record<string, unknown> {
  const matches = results.filter((booking) => {
    if (!isRecord(booking) || !isRecord(booking.header)) return invalid(`${PROVIDER} returned an invalid booking`);
    return [booking.header.backboneRef, booking.header.houseNo].some((reference) => squeeze(text(reference, 64)) === number);
  }) as Record<string, unknown>[];
  if (matches.length !== 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} listed no single booking under this number`);
  return matches[0]!;
}

/** The tracker's search for a booking number, and the booking under that number. */
export function parseScanGlobalReply(body: string, raw: string): CarrierResult {
  const number = normalizeScanGlobalNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    return invalid(`${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('result' in reply)) return invalid(`${PROVIDER} returned an invalid reply`);
  if (Array.isArray(reply.errors) && reply.errors.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the search`);
  const result = reply.result;
  if (!isRecord(result) || !Array.isArray(result.results) || result.results.length > MAX_BOOKINGS) return invalid(`${PROVIDER} returned an invalid reply`);
  if (!result.results.length) {
    if (result.totalCount !== 0) throw new IndeterminateError(PROVIDER, `${PROVIDER} listed no booking on the page it returned`);
    throw new NotFoundError(PROVIDER, `${PROVIDER} has no booking under this number`);
  }
  const booking = bookingFor(result.results as unknown[], number);
  const milestones = isRecord(booking.milestones) ? booking.milestones.allMilestones ?? [] : [];
  if (!Array.isArray(milestones) || milestones.length > MAX_ROWS) return invalid(`${PROVIDER} returned invalid milestones`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent & { time: string }; at: number; index: number }[] = [];
  for (const row of milestones as unknown[]) {
    if (!isRecord(row) || (row.time !== null && row.time !== undefined && !isRecord(row.time))) return invalid(`${PROVIDER} returned an invalid milestone`);
    const description = text(row.milestoneName, 200);
    const time = isRecord(row.time) ? instantOf(row.time) : null;
    if (!description || !time) continue;
    const location = placeOf(row.location);
    const at = DateTime.fromISO(time).toMillis();
    // The page lists one row for a name, place and instant, whichever containers share it.
    const key = JSON.stringify([description.toUpperCase(), location, at]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = scanGlobalStage(description);
    kept.push({ at, index: kept.length, event: { time, description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  kept.sort((a, b) => b.at - a.at || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  const weight = isRecord(booking.goods) ? booking.goods.totalWeightInKg : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time,
    expected_delivery: null,
    ...(typeof weight === 'number' && weight > 0 ? { weight_kg: weight } : {}),
    events,
  };
}
