/**
 * ShipX's shipment tracker on shipx.asia. The page asks `shipx.asia/api/track/<number>`, with spaces removed and
 * letters upper-cased, which answers `{countryCode, statuses}`: the destination country and the rows (`statusCode`,
 * `updatedDate`, `location`). The page names each code (`shipment_status_map`), lists the rows newest first and shows
 * `location` under the name: a country code, or a partner carrier's wording followed by "(Country: XX)" or
 * "(Country code: XX)". When live tracking is down the reply adds `fallback` and `staleAt`, and the page shows the last
 * known rows. A number ShipX does not hold gets HTTP 404 with the error "Failed to fetch tracking information."
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'ShipX';
export const SHIPX_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page takes 5 to 50 characters: a ShipX ID, a partner carrier's number or the seller's order reference. Taken
// here as letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,50}$/;
// "2026-04-01T04:34:48.2802529" or "2026-04-17T00:55:00"; an offset when the row states one.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,7})?)?(Z|[+-]\d{2}:?\d{2})?$/i;
// The only error the route gives a number ShipX does not hold.
const NOT_FOUND = 'Failed to fetch tracking information.';
// The country the page reads from a row's location.
const COUNTRY = /\(\s*Country(?:\s*code)?\s*:\s*([A-Za-z]{2,3})\s*\)/i;

/** Back from abroad and on its way to its sender, whose receipt has a code of its own. The service's own spelling. */
const FROM_OVERSEAS = 'SHIPMENT_RETUNRED_FROM_OVERSEAS';

/** The page's name for each status code, with the stage it gives. */
export const SHIPX_CODES: ReadonlyMap<string, { label: string; stage: Stage }> = new Map([
  ['SHIPMENT_GENERATED', { label: 'The shipment has been generated.', stage: 'registered' }],
  ['CREATING_FAILED', { label: 'The process of creating the shipment failed.', stage: 'exception' }],
  ['SHIPMENT_PICKED_UP', { label: 'The shipment has been picked up.', stage: 'accepted' }],
  ['SHIPMENT_DROPPED_OFF_AT_THE_COUNTER', { label: 'The shipment has been dropped off at the counter.', stage: 'accepted' }],
  ['SHIPMENT_RECEIVED_AT_HUB', { label: 'The shipment has been received at the hub.', stage: 'accepted' }],
  ['SHIPMENT_PROCESSING_AT_HUB', { label: 'The shipment is being processed at the hub.', stage: 'in_transit' }],
  ['SHIPMENT_LEFT_SGLINK_ORIGIN_FACILITY', { label: 'The shipment has left the ShipX origin facility.', stage: 'in_transit' }],
  ['SHIPMENT_IN_TRANSIT', { label: 'The shipment is in transit.', stage: 'in_transit' }],
  ['SHIPMENT_COMPLETED_THE_CUSTOMS_CLEARANCE', { label: 'The shipment has completed the customs clearance.', stage: 'in_transit' }],
  ['SHIPMENT_HOLD_BY_CUSTOMS_AT_DESTINATION', { label: 'The shipment is on hold by customs at destination.', stage: 'customs' }],
  // The service's own spelling.
  ['SHIPMENT_RECEIVERED_AT_DESTINATION', { label: 'The shipment has been received at the destination.', stage: 'in_transit' }],
  ['SHIPMENT_OUT_FOR_DELIVERY', { label: 'The shipment is out for delivery.', stage: 'out_for_delivery' }],
  ['SHIPMENT_DELIVERED', { label: 'The shipment has been delivered.', stage: 'delivered' }],
  ['SHIPMENT_DELIVERY_UNSUCCESSFUL', { label: 'Delivery was unsuccessful.', stage: 'failed_attempt' }],
  [FROM_OVERSEAS, { label: 'The shipment has been returned from overseas.', stage: 'exception' }],
  ['SHIPMENT_HOLD_AT_POINT_OF_DELIVERY', { label: 'The shipment is on hold at point of delivery.', stage: 'exception' }],
  ['SHIPMERNT_RETURNED_TO_SENDER', { label: 'The shipment has been returned to sender.', stage: 'returned' }],
  ['SHIPMENT_DAMAGED', { label: 'The shipment was damaged.', stage: 'exception' }],
  ['SHIPMENT_LOST', { label: 'The shipment has been lost.', stage: 'exception' }],
  ['SHIPMENT_FAILED_ATTEMPT', { label: 'Failed delivery attempt.', stage: 'failed_attempt' }],
  ['HOLD_FOR_PAYMENT', { label: 'The shipment is on hold for payment.', stage: 'exception' }],
]);

const STATUS_MAP: CarrierStatusMap = { stage: (code) => (code === null ? undefined : SHIPX_CODES.get(code)?.stage), gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A ShipX number as the page sends it: upper case and without spaces. */
export function normalizeShipxNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 50 letters, digits and hyphens`);
  return number;
}

/** A row's clock: an instant when the row states its offset, else its wall clock, which the page shows as written. */
function rowClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> & { wall: string } {
  const match = CLOCK.exec(text(value, 48));
  const invalid = () => new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  if (!match) throw invalid();
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) throw invalid();
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return { wall, local_time: wall };
  const offset = match[7].toUpperCase() === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  const instant = explicitOffsetTime(`${wall}${offset}`);
  if (!instant) throw invalid();
  return { wall, time: instant.iso };
}

/** A row's location as the page reads it: the country it names and the partner's wording before it. */
function placeOf(value: string): { country?: string; wording: string } {
  if (/^[A-Za-z]{2,3}$/.test(value)) return { country: countryCode(value) ?? value.toUpperCase(), wording: '' };
  const named = COUNTRY.exec(value);
  const wording = clean(value.replace(COUNTRY, ' '), 500);
  if (!named) return { wording };
  return { country: countryCode(named[1]) ?? named[1]!.toUpperCase(), wording };
}

/** The route's reply for one number, with the HTTP status it came with: the rows newest first. */
export function parseShipxReply(body: string, raw: string, status = 200): CarrierResult {
  normalizeShipxNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const errors = reply.errors ?? [];
  if (!Array.isArray(errors)) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid errors`);
  if (errors.length) {
    if (status === 404 && errors.length === 1 && text(errors[0], 200) === NOT_FOUND) {
      throw new NotFoundError(PROVIDER, `${PROVIDER} has no shipment under this number`);
    }
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  if (status !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  // The reply does not repeat the number, so its rows are taken as the number's.
  const rows = reply.statuses ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; wall: string; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const code = text(row.statusCode, 80);
    const known = SHIPX_CODES.get(code);
    const { country, wording } = placeOf(text(row.location, 500));
    // The partner's wording says more than the page's name for the code; the page shows the code itself when it has
    // no name for it.
    const description = wording || known?.label || code;
    if (!description) continue;
    const { wall, ...clock } = rowClock(row.updatedDate);
    const key = JSON.stringify([wall, code, description, country]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = known ? undefined : classifyWording(description, 'in_transit');
    kept.push({ wall, index: kept.length, event: { ...clock, description, ...(country ? { location: country } : {}),
      ...(code ? { provider_code: code } : {}),
      ...(code === FROM_OVERSEAS ? { return_state: 'under_way' as const } : {}),
      ...(known ? { stage: known.stage, stage_source: 'carrier_map' } : worded!.source === 'none' ? {} : { stage: worded!.stage, stage_source: worded!.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first by the clocks the rows state, as the page sorts them; rows of one second keep the reply's order.
  kept.sort((a, b) => b.wall.localeCompare(a.wall) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  const destination = countryCode(text(reply.countryCode, 3));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    events,
  };
}
