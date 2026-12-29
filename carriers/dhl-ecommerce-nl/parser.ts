import { detectCarrierMatch, isValidSscc } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { dayHours, pickupHours, pointTimeZone, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { signerOrSpot } from '../../core/result/signer.js';
import type { Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { explicitOffsetTime, type ParsedTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { dhlEcommerceNlStatus, keepsStage, startsReturn, statusForStage } from './status.js';

const PROVIDER = 'DHL eCommerce Netherlands';
const MAX_SCANS = 1_000;
const MAX_EVENTS = 100;
const NOT_FOUND = 'No parcel found for the given key(s)';
/** The scan that gives a parcel a new label for its way back. */
const RELABELED = 'PARCEL_RELABELED_FOR_RETURN_TO_SHIPPER';
/** The sender's data, which the page words as "Shipment not yet received or processed". */
const ANNOUNCED: readonly string[] = ['PRENOTIFICATION_RECEIVED', 'DATA_RECEIVED_WITH_PREFIX_LABEL'];
/** Stages that end a parcel's journey; a later notice or reminder does not undo them. */
const FINAL: readonly Stage[] = ['delivered', 'returned'];
/** The destinations that are a pickup point; the others are the recipient's address, a neighbour, a depot or the sender. */
const POINTS: readonly unknown[] = ['PARCEL_SHOP', 'PARCEL_STATION'];

/** A shipper's SSCC behind its GS1 `00`, unless detection selects DHL Paket, which issues its own. */
function isShipperSscc(number: string): boolean {
  return isValidSscc(number) && detectCarrierMatch(number).carrier !== 'dhl';
}

/**
 * The Benelux label families: JVGL and 3S barcodes, the MDP code, the JJD
 * licence plate of DHL's European road network, DHL Paket's international
 * `C…DE` parcel number, and a shipper's SSCC.
 */
export function normalizeDhlEcommerceNlNumber(raw: string): string {
  const number = raw.trim().toUpperCase().replace(/[\s.-]/g, '');
  if (!/^(?:JVGL[A-Z0-9]{8,30}|3S[A-Z0-9]{9,18}|JJD[A-Z0-9]{8,30}|MDP[A-Z0-9]{8}|C[A-Z]\d{9}DE)$/.test(number) && !isShipperSscc(number)) {
    throw new InvalidInputError(PROVIDER, 'DHL eCommerce Netherlands tracking requires a JVGL, 3S, JJD, MDP, C…DE or SSCC number');
  }
  return number;
}

/** The gateway answers an unknown key with one fixed sentence; any other 404 says nothing about the parcel. */
export function parseDhlEcommerceNlNotFound(body: string): never {
  if (body.trim() === NOT_FOUND) throw new NotFoundError(PROVIDER);
  throw new IndeterminateError(PROVIDER, 'DHL eCommerce Netherlands returned an inconclusive tracking error');
}

function parsedInstant(value: unknown): ParsedTime | undefined {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? explicitOffsetTime(value) ?? undefined : undefined;
}

function instant(value: unknown): string | undefined {
  return parsedInstant(value)?.iso;
}

type Estimate = Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> & { end?: number };

/** "Sorted incorrectly, delayed because of resorting and forwarding": the day planned before it no longer holds. */
const MISSORTED: readonly string[] = ['MISSORT', 'MIS_ROUTED'];

/**
 * The delivery estimate a scan carries, read as the tracking page reads it: a
 * planned window ("start/end") before a single expected moment. Both come with
 * offsets; a clock without one keeps only its day, and one that does not read
 * gives no estimate.
 */
function estimateOf(row: Record<string, unknown>): Estimate | undefined {
  const window = typeof row.plannedDeliveryTimeframe === 'string' ? row.plannedDeliveryTimeframe.split('/') : undefined;
  const clocks = window ?? (typeof row.momentIndication === 'string' ? [row.momentIndication] : undefined);
  if (!clocks) return undefined;
  if (clocks.length > 2) return {};
  const last = clocks.at(-1)!;
  const to = parsedInstant(last);
  const from = clocks.length === 2 ? parsedInstant(clocks[0]) : undefined;
  if (to && (clocks.length === 1 || from)) {
    if (from && from.timestamp > to.timestamp) return {};
    return { expected_delivery: to.iso, ...(from && from.timestamp < to.timestamp ? { expected_delivery_from: from.iso } : {}),
      end: to.timestamp };
  }
  const day = /^(\d{4}-\d{2}-\d{2})T/.exec(last)?.[1];
  return day ? { expected_delivery: day } : {};
}

/**
 * The scans a parcel gets under the return label it was given: the reply lists them as a second shipment, a return
 * created at the very second of the scan that relabelled the parcel. Without that match, or with two, it is another
 * parcel. The new label's own data says that nothing was received yet, so it is left out.
 */
function returnLabelScans(payload: readonly unknown[], shipment: Record<string, unknown>, scans: readonly unknown[]): Record<string, unknown>[] {
  const second = (value: unknown) => Math.floor((parsedInstant(value)?.timestamp ?? NaN) / 1_000);
  const relabelled = scans.filter(isRecord).filter((row) => row.status === RELABELED).map((row) => second(row.timestamp)).filter(Number.isFinite);
  const returns = payload.filter(isRecord).filter((other) => other !== shipment && other.type === 'RETOUR' && other.isReturn === true
    && relabelled.includes(second(other.created)));
  const events = returns.length === 1 ? returns[0]!.events : undefined;
  if (!Array.isArray(events) || events.length > MAX_SCANS) return [];
  return events.filter(isRecord).filter((row) => typeof row.status === 'string'
    && dhlEcommerceNlStatus(row.status, row.category).stage !== 'registered');
}

/** The one shipment of the reply that names the parcel asked for. */
function shipmentOf(payload: unknown, number: string): { shipment: Record<string, unknown>; listed: readonly unknown[] } {
  if (!Array.isArray(payload)) throw new SchemaError(PROVIDER, 'DHL eCommerce Netherlands returned an invalid tracking response');
  const matches = payload.filter(isRecord).filter((shipment) => shipment.barcode === number
    || (Array.isArray(shipment.barcodes) && shipment.barcodes.includes(number)));
  if (matches.length !== 1) throw new SchemaError(PROVIDER, 'DHL eCommerce Netherlands did not return one matching shipment');
  return { shipment: matches[0]!, listed: payload };
}

const join = (...parts: unknown[]) => parts.map((part) => cleanScalar(part, 120)).filter(Boolean).join(' ');

/** The street with its number, then the postcode and town. */
function addressLines(raw: unknown): string[] {
  const address = isRecord(raw) ? raw : {};
  return [join(address.street, address.houseNumber, address.addition), join(address.postalCode, address.city)].filter(Boolean);
}

/**
 * The point's week as the page lists it, from Monday (1): two openings for a day with a break, none for a day it doesn't name.
 * A point that lists days it is closed on gives no hours, since its week leaves them out.
 */
function pointHours(place: Record<string, unknown>, readAt: Date): PickupHours | null {
  const { closurePeriods = [] } = place;
  if (closurePeriods !== null && !(Array.isArray(closurePeriods) && !closurePeriods.length)) return null;
  const listed = Array.isArray(place.openingTimes) ? place.openingTimes.filter(isRecord) : [];
  const week = [1, 2, 3, 4, 5, 6, 7].map((weekDay): DayHours | null => {
    const openings = listed.filter((row) => row.weekDay === weekDay);
    return openings.length ? dayHours(openings.map((row) => [row.timeFrom, row.timeTo])) : null;
  });
  const address = isRecord(place.address) ? place.address : {};
  return pickupHours({ time_zone: pointTimeZone(address.countryCode, address.postalCode), read_at: readAt.toISOString(), week });
}

/** Whether the parcel waits at a pickup point, or was collected after a wait at one. */
export function dhlEcommerceNlWaited(result: CarrierResult): boolean {
  return result.current_stage === 'ready_for_pickup'
    || (result.current_stage === 'delivered' && Boolean(result.events?.some((event) => event.stage === 'ready_for_pickup')));
}

/** The ServicePoint or parcel locker the parcel waits at or was collected from: its name, then its street and its town. */
function pointOf(shipment: Record<string, unknown>, result: CarrierResult, readAt: Date): Pick<CarrierResult, 'pickup_point' | 'pickup_hours'> {
  // The page shows the last known destination before the one the parcel was sent to.
  const place = isRecord(shipment.lastKnownDestination) ? shipment.lastKnownDestination : shipment.destination;
  const name = isRecord(place) && POINTS.includes(place.type) ? clean(place.name, 160) : '';
  if (!isRecord(place) || !name || !dhlEcommerceNlWaited(result)) return {};
  const hours = result.current_stage === 'ready_for_pickup' ? pointHours(place, readAt) : null;
  return { pickup_point: [name, ...addressLines(place.address)].join('\n'), ...(hours ? { pickup_hours: hours } : {}) };
}

/** The point in the gateway's reply to a key with the delivery postcode. */
export function parseDhlEcommerceNlPoint(payload: unknown, rawNumber: string, result: CarrierResult, readAt = new Date()): Partial<CarrierResult> {
  return pointOf(shipmentOf(payload, normalizeDhlEcommerceNlNumber(rawNumber)).shipment, result, readAt);
}

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

/** What the tracking page shows beside the history. Names, addresses and codes are in the reply to a key with the delivery postcode alone. */
export function parseDhlEcommerceNlDetails(payload: unknown, rawNumber: string, result: CarrierResult, readAt = new Date()): Partial<CarrierResult> {
  const { shipment } = shipmentOf(payload, normalizeDhlEcommerceNlNumber(rawNumber));
  const view = isRecord(shipment.view) ? shipment.view : {};
  const sides = Array.isArray(shipment.dimensions) && shipment.dimensions.length === 3 && shipment.dimensions.every(positive) ? shipment.dimensions : null;
  // A label printed for a return names the customer as its shipper and the shop as its receiver.
  const [shipper, receiver] = shipment.isReturn === true ? [] : [view.shipper, view.receiver].map((party) => isRecord(party) ? party : undefined);
  const sender = clean(shipper?.name, 200);
  const name = clean(receiver?.name, 160);
  const address = addressLines(receiver?.address).join('\n');
  const proof = result.current_stage === 'delivered' && isRecord(view.mainProofOfDelivery) ? clean(view.mainProofOfDelivery.signedBy, 160) : '';
  const code = result.current_stage === 'ready_for_pickup' ? cleanScalar(view.servicePointPickupCode, 40) : '';
  return {
    ...(positive(shipment.weight) ? { weight_kg: shipment.weight } : {}), ...(sides ? { dimensions_text: `${sides.join(' × ')} cm` } : {}),
    ...(sender ? { sender_name: sender } : {}), ...(name ? { receiver_name: name } : {}), ...(address ? { receiver_address: address } : {}),
    ...(proof ? signerOrSpot(proof) : {}), ...(code ? { pickup_code: code } : {}), ...pointOf(shipment, result, readAt),
  };
}

export function parseDhlEcommerceNl(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizeDhlEcommerceNlNumber(rawNumber);
  const { shipment, listed: shipments } = shipmentOf(payload, number);
  if (!Array.isArray(shipment.events) || shipment.events.length > MAX_SCANS) {
    throw new SchemaError(PROVIDER, 'DHL eCommerce Netherlands returned invalid tracking events');
  }
  const own: readonly unknown[] = shipment.events;
  const underReturnLabel = new Set<unknown>(returnLabelScans(shipments, shipment, own));
  // The parcel's own scans can go on for a while after the relabelling. The sort keeps the order of scans at one instant.
  const clock = (row: unknown) => isRecord(row) ? parsedInstant(row.timestamp)?.timestamp ?? parsedInstant(row.localTimestamp)?.timestamp : undefined;
  const rows: unknown[] = [...own, ...underReturnLabel];
  if (underReturnLabel.size && rows.every((row) => clock(row) !== undefined)) rows.sort((left, right) => clock(left)! - clock(right)!);
  // The feed is oldest first and repeats a scan it received from two systems.
  const events: (CarrierEvent & { stage?: Stage })[] = [];
  const seen = new Set<string>();
  // From a scan that sends the parcel back, the courier's and the hub's scans are the return's. A delivery keeps
  // its stage, as a recipient can still collect the parcel at the last moment and the return's end has codes of its own,
  // unless it is under the return label: the sender has the parcel.
  let returning = false;
  let moved: (typeof events)[number] | undefined;
  let estimate: Estimate | undefined;
  for (const row of rows) {
    if (!isRecord(row) || typeof row.status !== 'string' || !/^[A-Z0-9][A-Z0-9_/-]{0,119}$/.test(row.status)) {
      throw new SchemaError(PROVIDER, 'DHL eCommerce Netherlands returned an invalid parcel scan');
    }
    const time = instant(row.timestamp) ?? instant(row.localTimestamp);
    estimate = estimateOf(row) ?? (MISSORTED.includes(row.status) ? undefined : estimate);
    const key = `${row.status}|${time ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { description, stage: listed } = dhlEcommerceNlStatus(row.status, row.category);
    // The gateway can file the sender's data after its first scans: a parcel it has sorted is no longer "not yet received".
    if (ANNOUNCED.includes(row.status) && events.some((event) => event.stage && event.stage !== 'registered')) continue;
    const before = events.at(-1)?.stage;
    const kept = !returning && keepsStage(row.status, before);
    const mapped = kept ? before : listed;
    returning ||= startsReturn(row.status) || underReturnLabel.has(row);
    const back = returning && (mapped !== 'delivered' || underReturnLabel.has(row));
    const stage = back && mapped ? returnLegStage(mapped) : mapped;
    events.push({ provider_code: row.status, description, ...(time ? { time } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}), ...(back ? { provider_leg: 'return' } : {}) });
    if (!kept) moved = events.at(-1);
  }
  if (!events.length) throw new IndeterminateError(PROVIDER, 'DHL eCommerce Netherlands returned no parcel history');
  events.reverse();
  const latest = events[0]!;
  const final = events.find((event) => event.stage && FINAL.includes(event.stage));
  const current = final ?? moved ?? latest;
  const stage = current.stage;
  const deliveredAt = stage === 'delivered' ? current.time ?? instant(shipment.deliveredAt) : undefined;
  // The newest estimate stands until a delivery, a ServicePoint, a return or a later scan overtakes it.
  const settled = returning || (stage !== undefined && (FINAL.includes(stage) || stage === 'ready_for_pickup'));
  const passed = estimate?.end !== undefined && latest.time !== undefined && estimate.end < Date.parse(latest.time);
  const expected = settled || passed ? undefined : estimate;
  return {
    status: stage ? statusForStage(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: current.description ?? null,
    last_update: latest.time ?? null,
    expected_delivery: expected?.expected_delivery ?? null,
    ...(expected?.expected_delivery_from ? { expected_delivery_from: expected.expected_delivery_from } : {}),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    events: events.slice(0, MAX_EVENTS),
  };
}
