import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { CHECKSUMS } from '../../core/detection/checksums.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectByDay } from '../../core/result/pickup.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { onReturnLeg, returnLegStage } from '../../core/status/returnLeg.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { russianPostCity, russianPostEnglish, russianPostKeepsStage, russianPostStage } from './status.js';

export const PROVIDER = 'Russian Post';

/** GS1-filtered domestic barcodes and postal S10 items, including incoming mail. */
export function russianPostNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if ((/^\d{14}$/.test(number) && CHECKSUMS.gs1(number)) || isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Russian Post requires a domestic barcode or postal S10 item with a valid check digit');
}

function text(value: unknown, max = 320): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 2000) throw new SchemaError(PROVIDER, 'Russian Post returned invalid scan text');
  return clean(value, max);
}

const COPY_TIME = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}):00(?:\.0{1,3})?([+-]\d{2}:\d{2})$/;
/** The export operation (type 33), the only one seen copied on UTC's wall clock. */
const COPIED_OPERATION = /^33\./;

/**
 * An export scan's second copy, rounded to the minute, that writes UTC's wall clock under the local offset: read as
 * UTC, its clock falls within two minutes of the same operation at the same place.
 */
function utcCopy(event: CarrierEvent, events: readonly CarrierEvent[], places: ReadonlyMap<CarrierEvent, string>): boolean {
  const match = COPY_TIME.exec(event.time ?? '');
  if (!match || /^[+-]00:00$/.test(match[2]!) || !COPIED_OPERATION.test(event.provider_code ?? '')) return false;
  const read = Date.parse(`${match[1]}:00Z`);
  return events.some((other) => other !== event && other.provider_code === event.provider_code
    && other.description === event.description && places.get(other) === places.get(event)
    && Math.abs(Date.parse(other.time!) - read) <= 120_000);
}

// The form of state after a country's name, "Moldova (Republic of)"; other words there can name another country, as
// "Congo (Democratic Republic of the)".
const STATE_FORM = /\s*\((?:(?:(?:Islamic|Bolivarian|United) )?Republic of|Kingdom of the|Plurinational State of|Federated States of)\)\s*$/i;

/** The arrival at the place of delivery, which the English feed words "Available for pickup at the Post Office". */
const AT_DELIVERY_OFFICE = '8.2';

// Where an item's expected delivery is over: it was handed over, waits at the office or goes back.
const PAST_ESTIMATE: ReadonlySet<string> = new Set(['delivered', 'ready_for_pickup', 'returned']);

/**
 * The day Russian Post expects to deliver, while the reply says the date can be shown. It counts days from the
 * acceptance and keeps the acceptance's time of day, so only its day says something.
 */
function estimatedDay(item: Record<string, unknown>, stage: string | undefined, newest: string): string | null {
  if (item.isReturned === true) return null;
  const trip = isRecord(item.shipmentTripInfo) ? item.shipmentTripInfo : {};
  if (trip.expectedDeliveryDateAvailable !== true || PAST_ESTIMATE.has(stage ?? '') || !explicitOffsetTime(trip.expectedDeliveryDate)) return null;
  const day = String(trip.expectedDeliveryDate).slice(0, 10);
  return day >= newest.slice(0, 10) ? day : null;
}

/**
 * An operation that hands an item to the store for unclaimed mail, or one of the store's own: forwarding to storage (4.5,
 * 4.6), temporary storage (type 7), the hand-over to it (15) and its intake (23).
 */
const TO_STORAGE = /^(?:4\.[56]|(?:7|15|23)\.\d+)$/;

/** The anonymous detailed read returns one whole trackingItem and its real scan history. */
export function parseRussianPost(payload: unknown, raw: string): CarrierResult {
  const number = russianPostNumber(raw);
  if (!Array.isArray(payload) || payload.length !== 1 || !isRecord(payload[0]) || !isRecord(payload[0].trackingItem)) {
    throw new SchemaError(PROVIDER, 'Russian Post returned an invalid tracking envelope');
  }
  const item = payload[0].trackingItem;
  if (typeof item.barcode !== 'string' || item.barcode.length > 64) throw new SchemaError(PROVIDER, 'Russian Post returned no item identity');
  if (normalizeTrackingNumber(item.barcode) !== number) throw new IndeterminateError(PROVIDER, 'Russian Post answered for another item');
  const rows = item.trackingHistoryItemList;
  if (!Array.isArray(rows) || rows.length > 1000) throw new SchemaError(PROVIDER, 'Russian Post returned an invalid history');
  // Unknown barcodes receive an echoed IN_PROGRESS shell with no operations.
  // Neither that default nor an empty array is evidence of a shipment or absence.
  if (!rows.length) throw new NoHistoryError(PROVIDER);
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  // Each scan's place without its postcode, by which its copies are told.
  const places = new Map<CarrierEvent, string>();
  let returnLeg = false;
  // Whether that return ended in the store for unclaimed mail: the item stays a problem, but no longer goes to its sender.
  let stored = false;
  // Whether a delivery was attempted, after which an item can wait at an office abroad.
  let attempted = false;
  // The stage of the scan before, which an operation that is no movement keeps (`russianPostKeepsStage`).
  let previous: CarrierEvent['stage'];
  const history: unknown[] = rows;
  for (const row of [...history].reverse()) {
    if (!isRecord(row) || typeof row.operationType !== 'number' || typeof row.operationAttr !== 'number'
      || !Number.isInteger(row.operationType) || !Number.isInteger(row.operationAttr)
      || row.operationType < 0 || row.operationType > 9999 || row.operationAttr < 0 || row.operationAttr > 9999) {
      throw new SchemaError(PROVIDER, 'Russian Post returned an invalid operation code');
    }
    if (row.operationType === 3) [returnLeg, stored] = [true, false];
    const code = `${row.operationType}.${row.operationAttr}`;
    const wording = text(row.humanStatus || row.humanOperationStatus);
    const description = russianPostEnglish(wording) ?? wording;
    const time = typeof row.date === 'string' ? row.date : '';
    if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(time) || !explicitOffsetTime(time)) {
      throw new SchemaError(PROVIDER, 'Russian Post returned an invalid scan timestamp');
    }
    const city = row.cityName == null || row.cityName === '' ? '' : russianPostCity(text(row.cityName, 160));
    const country = row.countryName == null || row.countryName === '' ? '' : text(row.countryName, 80);
    const place = [city, country].filter(Boolean).join(', ');
    // The office's postcode, by which Russian Post names its offices.
    const postcode = city && /^\d{6}$/.test(cleanScalar(row.index, 12)) ? cleanScalar(row.index, 12) : '';
    const location = [city, postcode, country].filter(Boolean).join(', ');
    if (row.operationType === 12 || row.operationType === 42) attempted = true;
    const mapped = russianPostStage(code, wording, returnLeg || (row === history[0] && item.isReturned === true));
    // Abroad it is the destination post's office receiving the item for its round, not an item waiting for its addressee.
    const read = mapped && code === AT_DELIVERY_OFFICE && country && countryCode(country) !== 'RU' && !attempted
      ? { ...mapped, stage: 'in_transit' as const } : mapped;
    // After a return operation, a movement, a round or a wait at an office is the item on its way back to the sender.
    const staged = read && returnLeg ? { ...read, stage: returnLegStage(read.stage) } : read;
    const held = !staged && russianPostKeepsStage(code) ? previous : undefined;
    const event: CarrierEvent = { time, description, provider_code: code, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : held ? { stage: held, stage_source: 'none' as const } : {}) };
    if (returnLeg && !stored && TO_STORAGE.test(code)) {
      stored = true;
      event.return_state = 'called_off';
    } else if (read && returnLeg && !stored) Object.assign(event, onReturnLeg(read.stage));
    if (row.operationType === 3 && event.stage === 'exception') event.return_state = 'under_way';
    if (event.stage) previous = event.stage;
    const key = JSON.stringify({ ...event, location: place });
    if (!seen.has(key)) { seen.add(key); events.push(event); places.set(event, place); }
  }
  // The carrier supplies newest first, including its sequence for equal times.
  const kept = events.filter((event) => !utcCopy(event, events, places)).reverse();
  const newest = kept[0]!;
  // The stage comes from the newest scan that is a movement: one that keeps the stage before it decides nothing.
  // A delivery stays the stage while only sorting or transport follows it: the item was handed over, and a later
  // sorting scan is a stray one. A post abroad can log an attempted delivery in the minute of the delivery itself.
  const delivery = kept.findIndex((event) => event.stage === 'delivered');
  const strayAfter = delivery > 0 && kept.slice(0, delivery).every((event) => !event.stage || event.stage === 'in_transit'
    || (/^(?:12|42)\./.test(event.provider_code ?? '') && Date.parse(event.time!) === Date.parse(kept[delivery]!.time!)));
  const decider = strayAfter ? kept[delivery]! : kept.find((event) => event.stage && event.stage_source !== 'none') ?? newest;
  const recipient = clean(item.recipient, 160);
  const destination = typeof item.destinationCountryName === 'string'
    ? countryCode(item.destinationCountryName) ?? countryCode(item.destinationCountryName.replace(STATE_FORM, '')) : null;
  const weight = typeof item.weight === 'number' && Number.isFinite(item.weight) && item.weight > 0 ? item.weight / 1000 : null;
  return { status: decider.stage ? languageStageStatus(decider.stage as Stage) : 'unknown',
    ...(decider.stage ? { current_stage: decider.stage, current_stage_source: decider.stage_source } : {}),
    last_status_text: (strayAfter ? decider : newest).description!, last_update: newest.time, expected_delivery: returnLeg ? null : estimatedDay(item, decider.stage, newest.time!), events: kept.slice(0, 100),
    ...(kept.length > 100 || (Array.isArray(item.hiddenHistoryList) && item.hiddenHistoryList.length > 0) ? { history_truncated: true } : {}),
    ...(weight === null ? {} : { weight_kg: weight }),
    ...(destination ? { destination_country: destination } : {}),
    // The last day itself; `endStorageDate` beside it is the midnight that ends it.
    ...collectByDay(decider.stage, item.lastDayInOps),
    ...(/\p{L}/u.test(recipient) ? { receiver_name: recipient } : {}),
    ...(decider.stage === 'delivered' ? { delivered_at: decider.time } : {}) };
}
