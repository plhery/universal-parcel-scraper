import { DateTime } from 'luxon';
import { returnedTrackingNumber } from '../../core/detection/returned.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { eventPoint, type CarrierEvent, type CarrierResult, type CarrierStatus, type PlannedEvent } from '../../core/result/index.js';
import { isDayAhead } from '../../core/result/window.js';
import type { Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { paddedDate } from '../../core/time/fields.js';
import { countryCode, explicitOffsetTime, zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { movementStage, STAGES } from './stages.js';

const PROVIDER = 'Nova Poshta';
// Code 9 also closes a return at the sending branch, and code 102 opens it.
const RETURN_OPENED = 'OrderCargoReturn';
const RETURN_CODE = '102';
const ROUND_CODE = '101';
const EVENT_STAGES: Readonly<Record<string, Stage>> = { [RETURN_OPENED]: 'exception', ShipmentReturnReceived: 'returned' };
// Arrival at, and collection from, the branch or locker the recipient chose.
const PICKUP_EVENTS = new Set(['ArrivalRecipientWarehouse', 'ArrivalRecipientPostomat', 'ReceivedWarehouse']);
// Partners abroad that deliver Nova Poshta exports under their own number.
const PARTNERS: Readonly<Record<string, string>> = { UPS: 'ups', PylonLogisticsUPS: 'ups', PylonLogisticsGofoExpress: 'gofo' };
const REDIRECT_REFERENCE = 'NPU_Redirecting';
const DELIVERY_REFERENCES = new Set(['NPU', REDIRECT_REFERENCE]);
// The waybill a parcel goes back to its sender under. The feed goes on with that waybill's movements.
const RETURN_REFERENCE = 'NPU_Return';
const ENGLISH_REGIONS = new Intl.DisplayNames(['en'], { type: 'region' });
/**
 * A movement's town. The legs of an import before Ukraine's own network, an airport's or a sorting centre's, come with neither town
 * nor terminal, only a country: it is the place. A terminal's movement can name Ukraine for one in Warsaw, so its country is not read.
 */
function movementPlace(row: Record<string, unknown>): string {
  const town = clean(row.settlement_name, 200), country = clean(row.country_code, 8).toUpperCase();
  const terminal = isRecord(row.division_coordinates) && typeof row.division_coordinates.latitude === 'number';
  return town || terminal || countryCode(country) !== country ? town : ENGLISH_REGIONS.of(country)!;
}
function movementTime(value: unknown): string | undefined {
  const text = clean(value, 64);
  // Luxon normalizes impossible offsets; those must remain unresolved.
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(text)
    ? explicitOffsetTime(text)?.iso : undefined;
}
/** The day an instant falls on in Kyiv, whose clock the result names. */
function kyivDay(time: string | undefined): string | null {
  return time ? DateTime.fromISO(time).setZone('Europe/Kyiv').toISODate() : null;
}
function statusOf(stage: string | undefined): CarrierStatus {
  return stage === 'delivered' ? 'delivered' : stage === 'out_for_delivery' ? 'out_for_delivery'
    : ['returned', 'exception', 'failed_attempt'].includes(stage ?? '') ? 'exception'
      : ['registered', 'pending'].includes(stage ?? '') ? 'pending' : stage ? 'in_transit' : 'unknown';
}
// Domestic families named by the official tracking client's router.
const WAYBILL = /^(?:1\d{13}|(?:20[4678]|590|595)\d{11}|(?:21|51)\d{12})$/;
// Nova Post's international shipments as novapost.com's tracker routes them to the same
// movement feed: SH or TN, two letters for the country and ten digits, at times after RS.
const INTERNATIONAL = /^(?:RS)?(?:SH|TN)[A-Z]{2}\d{10}$/;
export function normalizeNovaPoshtaNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!WAYBILL.test(number) && !INTERNATIONAL.test(number)) {
    throw new InvalidInputError(PROVIDER, 'Nova Poshta requires a Ukrainian waybill or a Nova Post international number');
  }
  return number;
}
/** Whether a number is a Ukrainian waybill, the only kind the older status API knows. */
export function isNovaPoshtaWaybill(number: string): boolean {
  return WAYBILL.test(number);
}
function kyivTime(value: unknown): string | undefined {
  const text = paddedDate(clean(value, 64)).replace(/^(\d{2})\.(\d{2})\.(?=\d{4} )/, '$1-$2-');
  const format = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text) ? 'yyyy-MM-dd HH:mm:ss'
    : /^\d{2}-\d{2}-\d{4} \d{2}:\d{2}:\d{2}$/.test(text) ? 'dd-MM-yyyy HH:mm:ss' : null;
  return format ? zonedTime(text, format, 'Europe/Kyiv')?.iso : undefined;
}
export function parseNovaPoshta(payload: unknown, raw: string): CarrierResult {
  const number = normalizeNovaPoshtaNumber(raw);
  // It answers "not found" for any international number, so its answer says nothing about one.
  if (!isNovaPoshtaWaybill(number)) throw new IndeterminateError(PROVIDER, 'Nova Poshta status summaries cover Ukrainian waybills only');
  if (!isRecord(payload) || !Array.isArray(payload.errors) || !Array.isArray(payload.data)) throw new SchemaError(PROVIDER);
  if (payload.success === false || payload.errors.length) throw new IndeterminateError(PROVIDER, 'Nova Poshta could not return shipment details');
  if (payload.success !== true || payload.data.length !== 1 || !isRecord(payload.data[0])) throw new SchemaError(PROVIDER);
  const item = payload.data[0];
  if (typeof item.Number !== 'string' || normalizeTrackingNumber(item.Number) !== number) throw new SchemaError(PROVIDER, 'Nova Poshta returned a different shipment');
  const code = clean(item.StatusCode, 32), description = clean(item.Status, 1000);
  if (!code || !description) throw new SchemaError(PROVIDER, 'Nova Poshta returned no status');
  if (code === '3') throw new NotFoundError(PROVIDER);
  const stage = STAGES[code];
  const status: CarrierStatus = stage === 'delivered' ? 'delivered' : stage === 'out_for_delivery' ? 'out_for_delivery'
    : stage === 'exception' || stage === 'failed_attempt' ? 'exception'
      : stage === 'registered' ? 'pending' : stage ? 'in_transit' : 'unknown';
  // DateCreated is booking, TrackingUpdateDate is metadata refresh. Neither is
  // an instant for the current status. RecipientDateTime explicitly records receipt.
  // An export's is written hours after the partner abroad handed the parcel over.
  const exported = clean(item.InternationalDeliveryType, 32) === 'Export';
  const delivered = stage === 'delivered' && !exported ? kyivTime(item.RecipientDateTime) : undefined;
  const back = code === RETURN_CODE;
  // The planned arrival, over once the parcel waits or is collected and once a later day has a scan.
  const scheduled = ['ready_for_pickup', 'delivered', 'exception', 'failed_attempt'].includes(stage ?? '') ? undefined : kyivTime(item.ScheduledDeliveryDate);
  const scanned = /^\d{2}:\d{2} (\d{2})\.(\d{2})\.(\d{4})$/.exec(clean(item.DateScan, 32));
  const expected = scheduled && scanned && scheduled.slice(0, 10) >= `${scanned[3]}-${scanned[2]}-${scanned[1]}` ? scheduled : undefined;
  // Weighed, not the billed weight, which can be the size's.
  const weight = typeof item.FactualWeight === 'string' && /^\d{1,4}(?:\.\d{1,3})?$/.test(item.FactualWeight) ? Number(item.FactualWeight) : 0;
  const town = back ? '' : clean(item.CityRecipient, 200);
  // The recipient's branch: a parcel brought to the door has one too, so it is named only where one waits.
  const branch = stage === 'ready_for_pickup' ? clean(item.WarehouseRecipientAddress, 300) : '';
  return { status, ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    ...(code === RETURN_CODE ? { return_state: 'under_way' as const } : {}),
    last_status_text: description, last_update: delivered ?? null, ...(delivered ? { delivered_at: delivered } : {}),
    ...(expected ? { expected_delivery: expected } : {}), ...(weight ? { weight_kg: weight } : {}), ...(town ? { receiver_address: town } : {}),
    ...(branch ? { pickup_point: branch } : {}), timezone: 'Europe/Kyiv', summary_only: true, events: [] };
}
/**
 * The street of the branch or locker `point` names, "branch 10" and its town: the status API writes the same one as
 * "м. Київ, Відділення №10 (до 30 кг): вул. Прикладна, 9". Another branch's number, after a change of branch, gives none.
 */
export function novaPoshtaBranchStreet(payload: unknown, number: string, point: string): string {
  const item = isRecord(payload) && Array.isArray(payload.data) && payload.data.length === 1 ? payload.data[0] as unknown : undefined;
  if (!isRecord(item) || typeof item.Number !== 'string' || normalizeTrackingNumber(item.Number) !== number) return '';
  const branch = / (\d{1,6})$/.exec(point.split('\n')[0]!)?.[1];
  const [, named, street] = /№\s*(\d{1,6})(?!\d)[^:]*:\s*(.+)$/.exec(clean(item.WarehouseRecipientAddress, 300)) ?? [];
  return branch && named === branch ? street! : '';
}
/** Whether a movement feed names another waybill the parcel was redirected under: the waybill asked may keep the first branch, whose number another town's can share. */
export function isNovaPoshtaRedirected(payload: unknown, number: string): boolean {
  return isRecord(payload) && [payload.alternativeNumbersGW, payload.alternativeNumbersGWNew].some(references => Array.isArray(references)
    && references.some(reference => isRecord(reference) && reference.name === REDIRECT_REFERENCE && normalizeTrackingNumber(String(reference.number)) !== number));
}

/** The current public site's movement feed, including carrier-bound rerouting. */
export function parseNovaPoshtaHistory(payload: unknown, raw: string): CarrierResult {
  const number = normalizeNovaPoshtaNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER);
  if (isRecord(payload.errors)) throw new IndeterminateError(PROVIDER, 'Nova Poshta could not return movement history');
  if (typeof payload.number !== 'string' || normalizeTrackingNumber(payload.number) !== number) {
    throw new SchemaError(PROVIDER, 'Nova Poshta returned a different shipment');
  }
  if (!Array.isArray(payload.tracking) || payload.tracking.length > 1000) throw new SchemaError(PROVIDER);
  const parcelNumbers = new Set([number]);
  if (payload.parcels !== undefined) {
    if (!Array.isArray(payload.parcels) || payload.parcels.length > 1000) throw new SchemaError(PROVIDER);
    for (const parcel of payload.parcels) {
      if (!isRecord(parcel) || typeof parcel.number !== 'string' || !parcel.number.trim() || parcel.number.length > 64) throw new SchemaError(PROVIDER);
      parcelNumbers.add(normalizeTrackingNumber(parcel.number));
    }
  }
  // The website lists redirected and return waybills beside payment and order
  // references. Only the waybills the parcel itself travels under may extend this history.
  const returnNumbers = new Set<string>();
  for (const field of ['alternativeNumbersGW', 'alternativeNumbersGWNew']) {
    const references = payload[field];
    if (references === undefined) continue;
    if (!Array.isArray(references) || references.length > 100) throw new SchemaError(PROVIDER);
    for (const reference of references) {
      if (!isRecord(reference) || typeof reference.name !== 'string' || typeof reference.number !== 'string'
        || !reference.number.trim() || reference.number.length > 64) throw new SchemaError(PROVIDER);
      if (DELIVERY_REFERENCES.has(reference.name)) parcelNumbers.add(normalizeTrackingNumber(reference.number));
      if (reference.name === RETURN_REFERENCE) returnNumbers.add(normalizeTrackingNumber(reference.number));
    }
  }
  let current: CarrierEvent | undefined;
  const points = new Map<CarrierEvent, string>();
  const ahead: (PlannedEvent & { time: string })[] = [];
  const events: CarrierEvent[] = payload.tracking.flatMap(row => {
    const waybill = isRecord(row) && typeof row.parcel_number === 'string' ? normalizeTrackingNumber(row.parcel_number) : '';
    const returning = !parcelNumbers.has(waybill) && returnNumbers.has(waybill);
    if (!isRecord(row) || !returning && !parcelNumbers.has(waybill)) throw new SchemaError(PROVIDER, 'Nova Poshta returned mixed shipment history');
    if (typeof row.event_status !== 'string' || !['passed', 'now', 'future'].includes(row.event_status)) throw new SchemaError(PROVIDER, 'Nova Poshta returned an invalid movement state');
    const description = clean(row.event_name, 1000), code = clean(row.code, 32);
    const timeText = clean(row.date, 64), time = movementTime(timeText);
    const location = movementPlace(row);
    // A dated future rail point is a plan, not a completed scan.
    if (row.event_status === 'future') {
      if (description && time) ahead.push({ time, description, ...(location ? { location } : {}) });
      return [];
    }
    if (!description || !code) throw new SchemaError(PROVIDER, 'Nova Poshta returned an empty movement');
    const name = clean(row.event, 64);
    const mapped = EVENT_STAGES[name] ?? movementStage(code, description);
    // A movement towards the sender is the return under way, and its delivery the return.
    const stage = returning && mapped ? returnLegStage(mapped) : mapped;
    const clock = time ? { time } : timeText ? { provider_time_text: timeText } : {};
    // Where the terminal stands: Nova Poshta gives it for its own abroad.
    const point = location && isRecord(row.division_coordinates)
      ? eventPoint(row.division_coordinates.latitude, row.division_coordinates.longitude) : null;
    const event: CarrierEvent = { ...(returning && mapped === 'delivered'
      ? { description: 'Returned to the sender', original_description: description } : { description }),
      provider_code: code, ...clock, ...(location ? { location } : {}), ...(point ? { point } : {}), ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
      ...(name === RETURN_OPENED ? { return_state: 'under_way' } : {}), ...(returning ? { provider_leg: 'return' } : {}) };
    const division = clean(row.division_name, 200);
    if (PICKUP_EVENTS.has(name) && division) points.set(event, location ? `${division}\n${location}` : division);
    if (row.event_status === 'now') {
      if (current) throw new IndeterminateError(PROVIDER, 'Nova Poshta returned multiple current movements');
      current = event;
    }
    return [event];
  });
  if (!events.length) throw new IndeterminateError(PROVIDER, 'Nova Poshta returned no completed movement history');
  // The official tracker reverses its oldest-first path for display. Preserve
  // that order when any clock cannot be resolved.
  events.reverse();
  if (events.every(event => event.time)) events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  const unique = events.filter((event, index) => events.findIndex(other => JSON.stringify(other) === JSON.stringify(event)) === index);
  collectionRounds(unique);
  const latest = current ?? unique[0]!;
  const status = statusOf(latest.stage);
  const back = unique.some(event => event.stage === 'returned' || event.return_state || event.provider_leg === 'return');
  // The schedule is the arrival at the recipient's branch or door; it has
  // passed once the parcel waits there, is collected or goes back. The feed
  // keeps it after a later day's scan too, and after a round that failed that day.
  const settled = back || latest.stage === 'ready_for_pickup' || latest.stage === 'delivered';
  const scheduled = settled ? undefined : movementTime(payload.scheduled_delivery_date);
  const expected = scheduled && isDayAhead(kyivDay(scheduled)!, unique, ({ time }) => kyivDay(time)) ? scheduled : undefined;
  // The steps still to come. One the parcel's newest scan has overtaken is no plan any more.
  const newest = Math.max(...unique.map(event => event.time ? Date.parse(event.time) : Infinity));
  const planned = settled ? [] : ahead.filter(step => Date.parse(step.time) > newest);
  const weight = typeof payload.total_weight === 'number' && Number.isFinite(payload.total_weight) && payload.total_weight > 0 ? payload.total_weight : undefined;
  const pickupPoint = latest.stage === 'ready_for_pickup' || latest.stage === 'delivered' ? points.get(latest) : undefined;
  // A return names the sender's country and town as the recipient's.
  const forward = isRecord(payload.recipient) && !back ? payload.recipient : undefined;
  const destination = forward ? clean(forward.country_code, 8).toUpperCase() : '';
  // The recipient's town, the only part of the address the movement feed gives.
  const town = forward ? clean(forward.settlement, 200) : '';
  const partner = partnerOf(payload);
  return { status, ...(latest.stage ? { current_stage: latest.stage, current_stage_source: latest.stage_source } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null,
    ...(status === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(expected ? { expected_delivery: expected } : {}), ...(weight ? { weight_kg: weight } : {}),
    ...(dimensionsOf(payload.parcels) ?? {}), ...(pickupPoint ? { pickup_point: pickupPoint } : {}),
    ...(/^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}), ...(town ? { receiver_address: town } : {}),
    ...(partner ?? {}), ...(planned.length ? { planned_events: planned } : {}),
    timezone: 'Europe/Kyiv', events: unique.slice(0, 100) };
}
/**
 * The courier who sets out to collect the parcel at the sender's door comes under the round's code and words, "The courier
 * has left for the recipient". While Nova Poshta only has the order, nothing has moved. Events are newest first.
 */
function collectionRounds(events: CarrierEvent[]): void {
  let ordered = false;
  for (const event of [...events].reverse()) {
    if (event.stage === 'registered') ordered = true;
    else if (ordered && event.provider_code === ROUND_CODE) event.stage = 'registered';
    else return;
  }
}
// The size every import from China comes with, whatever it weighs.
const IMPORT_SIZE = '11 × 6 × 6';
/** A single parcel's declared size; a multi-piece waybill has no one size. */
function dimensionsOf(parcels: unknown): { dimensions_text: string } | undefined {
  if (!Array.isArray(parcels) || parcels.length !== 1 || !isRecord(parcels[0])) return undefined;
  const sides = [parcels[0].length, parcels[0].width, parcels[0].height];
  return sides.every(side => typeof side === 'number' && Number.isFinite(side) && side > 0 && side < 10_000) && sides.join(' × ') !== IMPORT_SIZE
    ? { dimensions_text: `${sides.join(' × ')} cm` } : undefined;
}
function partnerOf(payload: Record<string, unknown>): { delivery_carrier: string; delivery_tracking_number: string } | undefined {
  for (const field of ['alternativeNumbersGWNew', 'alternativeNumbersGW']) {
    const references = payload[field];
    if (!Array.isArray(references)) continue;
    for (const reference of references) {
      if (!isRecord(reference) || typeof reference.name !== 'string' || !Object.hasOwn(PARTNERS, reference.name)) continue;
      const number = returnedTrackingNumber(reference.number);
      if (/^[A-Z0-9]{8,40}$/.test(number)) return { delivery_carrier: PARTNERS[reference.name]!, delivery_tracking_number: number };
    }
  }
  return undefined;
}
