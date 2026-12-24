/**
 * FREJA's road tracker at en.freja.com/online-services/track-and-trace-road. The page's script (`tnt/tnt.js` in the
 * site's theme) posts the number as `t` to `tnt/tid_script.php`, a FREJA transport ID, and when that answers no
 * success posts it as `s` to `tnt/sscc_script.php`, an SSCC. Both answer `{success, response, errors}`. The page draws
 * the response's rows (`statuslogs`: `statusCode`, `date`, `time`, `location`) under its own names for seven codes,
 * leaving out any other code and a terminal or bonded-warehouse row without a place; a pickup or delivery row without
 * a place shows the pickup or delivery town (`pickupCity`, `deliveryCity` and their country codes). It shows the
 * estimated arrival day (`lastETADate`, `YYYYMMDD`) when `eTAInactive` is `NO`. A number neither lookup holds answers
 * `success: false` with the error `Err001: TrackingId not found` or `Err001: SSCC not found`.
 *
 * The response also names the sender and recipient, the delivery postcode and town, who signed the delivery row and
 * the gross weight, which the page writes in kilograms. The sender's address and reference, the coordinates and the
 * number of units are not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay, countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'FREJA';
export const FREJA_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page posts whatever is typed and reads a number from its address as letters and digits. Taken here as 5 to 40
// letters and digits with a digit: a transport ID or an SSCC.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,40}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const ETA_DAY = /^(\d{4})(\d{2})(\d{2})$/;
// The answer each lookup gives a number it does not hold.
const MISSING = /^Err001: (?:TrackingId|SSCC) not found$/i;

/** The codes the page draws, under the names it gives them, and the stage each gives. */
export const FREJA_CODES: ReadonlyMap<string, { name: string; stage: Stage }> = new Map([
  ['0', { name: 'Consignment created', stage: 'registered' }],
  ['505', { name: 'Consignment picked up', stage: 'accepted' }],
  ['1', { name: 'Scanned into terminal', stage: 'in_transit' }],
  ['54', { name: 'Scanned out of terminal', stage: 'in_transit' }],
  ['95', { name: 'Stored at bonded warehouse', stage: 'in_transit' }],
  // The page ticks every step up to delivered for an archived proof of delivery, as for a delivery.
  ['12', { name: 'POD archived', stage: 'delivered' }],
  ['21', { name: 'Consignment delivered', stage: 'delivered' }],
]);
// The codes the page draws only with a place.
const PLACED = new Set(['1', '54', '95']);
const STATUS_MAP: CarrierStatusMap = { stage: (code) => (code === null ? undefined : FREJA_CODES.get(code)?.stage), gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** A FREJA transport ID or SSCC, upper case and without spaces. */
export function normalizeFrejaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters and digits`);
  return number;
}

/** A place as the page fills it in: a row's own, which the page leaves out when it is "0" or "undefined". */
function placeOf(value: unknown): string {
  const place = text(value, 120);
  return place === '0' || place.toLowerCase() === 'undefined' ? '' : place;
}

/** The town the page shows for a pickup or delivery row without a place. */
function townOf(response: Record<string, unknown>, side: 'pickup' | 'delivery'): string {
  const town = text(response[`${side}City`], 80);
  const country = countryCode(text(response[`${side}CountryCode`], 2));
  return town ? `${town}${country ? `, ${country}` : ''}` : '';
}

/** A row's wall clock: the page writes its day and time with no zone, and rows are written in several countries. */
function wallClock(day: unknown, time: unknown): string {
  const date = DAY.exec(text(day, 20));
  const clock = CLOCK.exec(text(time, 20));
  const valid = date && calendarDay(Number(date[1]), Number(date[2]), Number(date[3]));
  if (!valid || !clock) return invalid(`${PROVIDER} returned an invalid row time`);
  return `${valid}T${clock[1]}:${clock[2]}:${clock[3] ?? '00'}`;
}

/** The estimated arrival day, when the page shows it. */
function estimate(response: Record<string, unknown>): string | null {
  if (response.eTAInactive !== 'NO') return null;
  const value = response.lastETADate;
  const day = ETA_DAY.exec(typeof value === 'number' ? String(value) : text(value, 8));
  return day ? calendarDay(Number(day[1]), Number(day[2]), Number(day[3])) : null;
}

/** The weight the page writes in kilograms. */
function weightOf(value: unknown): number | null {
  const weight = typeof value === 'string' && /^\d{1,6}(?:\.\d{1,3})?$/.test(value.trim()) ? Number(value) : value;
  return typeof weight === 'number' && Number.isFinite(weight) && weight > 0 && weight < 1_000_000 ? weight : null;
}

/** Who sent it, who receives it and where, and who signed the delivery row once it is delivered. */
function detailsOf(response: Record<string, unknown>, rows: readonly unknown[], delivered: boolean): Partial<CarrierResult> {
  const sender = text(response.pickupName, 120);
  const receiver = text(response.deliveryName, 120);
  const address = [text(response.deliveryZipcode, 20), text(response.deliveryCity, 80)].filter(Boolean).join(' ');
  const country = countryCode(text(response.deliveryCountryCode, 2));
  const weight = weightOf(response.grossWeight);
  const signer = delivered
    ? rows.filter(isRecord).filter((row) => String(row.statusCode) === '21').map((row) => text(row.personToSign, 120)).find(Boolean)
    : undefined;
  return {
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(weight === null ? {} : { weight_kg: weight }),
    ...(signer ? { signed_by: signer } : {}),
  };
}

/** A lookup that holds no such number says so; any other refusal is inconclusive. */
export type FrejaRefusal = 'not_found' | 'refused';

/** One lookup's reply: the shipment, or why the lookup gave none. */
export function parseFrejaReply(body: string, raw: string): CarrierResult | FrejaRefusal {
  normalizeFrejaNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    return invalid(`${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || typeof reply.success !== 'boolean') return invalid(`${PROVIDER} returned an invalid reply`);
  if (!reply.success) {
    const errors = Array.isArray(reply.errors) ? reply.errors.filter(isRecord).map((error) => text(error.text, 200)) : [];
    return errors.length && errors.every((error) => MISSING.test(error)) ? 'not_found' : 'refused';
  }
  const response = reply.response;
  if (!isRecord(response)) return invalid(`${PROVIDER} returned an invalid shipment`);
  const rows = response.statuslogs ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) return invalid(`${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent & { local_time: string }; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) return invalid(`${PROVIDER} returned an invalid row`);
    const code = typeof row.statusCode === 'number' ? String(row.statusCode) : text(row.statusCode, 10);
    const known = FREJA_CODES.get(code);
    if (!known) continue;
    let location = placeOf(row.location);
    if (!location && PLACED.has(code)) continue;
    if (!location && code === '505') location = townOf(response, 'pickup');
    if (!location && code === '21') location = townOf(response, 'delivery');
    const local = wallClock(row.date, row.time);
    const key = JSON.stringify([code, local, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ index: kept.length, event: { local_time: local, description: known.name, ...(location ? { location } : {}),
      provider_code: code, stage: known.stage, stage_source: 'carrier_map' } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one second keep the reply's order, which is newest first.
  kept.sort((a, b) => b.event.local_time.localeCompare(a.event.local_time) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const stage = leadingScan(events, STATUS_MAP)?.stage as Stage | undefined;
  const eta = stage === 'delivered' ? null : estimate(response);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time,
    expected_delivery: eta,
    ...detailsOf(response, rows, stage === 'delivered'),
    events,
  };
}

/**
 * Both lookups' refusals, as the page reads them: it asks the SSCC lookup when the transport ID's gives no shipment.
 * Not found only when both say they hold no such number.
 */
export function frejaRefusal(transportId: FrejaRefusal, sscc: FrejaRefusal): never {
  if (transportId === 'not_found' && sscc === 'not_found') {
    throw new NotFoundError(PROVIDER, `${PROVIDER} has no shipment under this transport ID or SSCC`);
  }
  throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
}
