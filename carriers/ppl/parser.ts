import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { dayHours, pickupHours, pointTimeZone, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { dayStands, windowEstimate } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { readReturnLeg } from '../../core/status/returnLeg.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { pplGoesBack, pplStage } from './status.js';

export const PPL = 'PPL';
const NOT_FOUND = 'service.TrackAndTrace.ShipmentNotFound';
const MAX_SCANS = 500;
// The portal's type of the sender's entry in `addresses`.
const SENDER = 4;
// A clock of the delivery window, "08:00".
const HOUR = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const SETTLED: ReadonlySet<Stage> = new Set(['delivered', 'returned', 'ready_for_pickup']);
// The scans after which a day that has passed no longer stands: a failed visit, a wait at a point, a problem.
const ENDS: ReadonlySet<string | undefined> = new Set(['failed_attempt', 'ready_for_pickup', 'exception']);

export function normalizePplNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^\d{11}$/.test(number)) throw new InvalidInputError(PPL, 'PPL requires an eleven-digit parcel number');
  return number;
}

/**
 * The tracking service's HTTP 400 problem reply. Only its shipment-not-found
 * detail, for the requested number when it names one, means PPL does not know
 * the parcel; any other rejection proves nothing.
 */
export function parsePplRejection(payload: unknown, rawNumber: string): never {
  const number = normalizePplNumber(rawNumber);
  if (!isRecord(payload)) throw new SchemaError(PPL, 'PPL returned an invalid error reply');
  if (payload.instance != null && payload.instance !== `/TrackAndTrace/${number}`) {
    throw new SchemaError(PPL, 'PPL answered for another parcel');
  }
  if (payload.detail === NOT_FOUND) throw new NotFoundError(PPL);
  throw new IndeterminateError(PPL, 'PPL rejected the tracking request');
}

interface Scan {
  event: CarrierEvent;
  timestamp: number | null;
}

function scan(row: unknown): Scan {
  if (!isRecord(row)) throw new SchemaError(PPL, 'PPL returned an invalid scan');
  const code = clean(row.code, 100);
  const description = clean(row.eventText, 500);
  if (!code || !description) throw new SchemaError(PPL, 'PPL returned a scan without its code or wording');
  // Scan clocks carry an explicit offset; one without stays unresolved text.
  const time = explicitOffsetTime(row.eventDate);
  const text = time ? '' : clean(row.eventDate, 64);
  const stage = pplStage(code);
  return { timestamp: time?.timestamp ?? null, event: {
    description, provider_code: code, ...(time ? { time: time.iso } : text ? { provider_time_text: text } : {}),
    ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
    ...(pplGoesBack(code) ? { return_state: 'under_way' as const } : {}),
  } };
}

/** The expected delivery day, only while the portal itself shows one and the parcel is still on its way. */
function estimatedDay(payload: Record<string, unknown>, stage: Stage | undefined, events: readonly CarrierEvent[]): string | null {
  if (payload.showDeliveryDate !== true || !stage || SETTLED.has(stage)) return null;
  const estimate = explicitOffsetTime(payload.expectedDeliveryDate);
  if (!estimate) return null;
  const day = estimate.iso.slice(0, 10);
  return dayStands(day, events, ({ time }) => time, ({ stage: scanned }) => ENDS.has(scanned)) ? day : null;
}

/**
 * The hours of the day's delivery, `timeWindow`, which the portal puts into the wording of the
 * `LoadingForDelivery.TimeWindow` scan: two clocks of that scan's day ("08:00" and "10:00"). Two instants of the day
 * are read too; any other window is named as unread.
 */
function deliveryWindow(payload: Record<string, unknown>, newest: CarrierEvent | undefined): Partial<CarrierResult> {
  if (newest?.provider_code !== 'LoadingForDelivery.TimeWindow' || !isRecord(payload.timeWindow)) return {};
  const window = payload.timeWindow;
  const from = explicitOffsetTime(window.from);
  const to = explicitOffsetTime(window.to);
  if (from && to && from.timestamp < to.timestamp && to.iso.slice(0, 10) === newest.time?.slice(0, 10)) {
    return { expected_delivery_from: from.iso, expected_delivery: to.iso };
  }
  const day = newest.time?.slice(0, 10);
  const [opens, closes] = [clean(window.from, 16), clean(window.to, 16)];
  if (day && HOUR.test(opens) && HOUR.test(closes) && opens < closes) return { ...windowEstimate(`${day} ${opens}`, `${day} ${closes}`) };
  return unreadEstimates({ 'timeWindow.from': window.from, 'timeWindow.to': window.to });
}

/**
 * The partner abroad that delivers the parcel, from the link to its tracker the reply gives. The
 * link must carry the partner's number, and its host and path must name one catalog carrier.
 */
function partnerHandoff(payload: Record<string, unknown>, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const reference = normalizeTrackingNumber(clean(payload.externalShipmentId, 64)).toUpperCase();
  const link = clean(payload.partnerUrl, 500);
  if (!/^[A-Z0-9]{4,40}$/.test(reference) || reference === number || !link.toUpperCase().includes(reference)) return {};
  const partner = carrierIdFromPartner('', link);
  return partner && partner !== 'ppl' ? { delivery_carrier: partner, delivery_tracking_number: reference } : {};
}

/** A ParcelShop or ParcelBox: its name, address and PPL's note on how to find it, a line each. */
function accessPointOf(point: Record<string, unknown>): string {
  const name = clean(point.name, 160);
  if (!name) return '';
  const town = [clean(point.zipCode, 12), clean(point.city, 80)].filter(Boolean).join(' ');
  return [name, [clean(point.street, 160), town].filter(Boolean).join(', '), clean(point.note, 200)].filter(Boolean).join('\n');
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** The point's week, a day a line: "Mon;08:00;12:00;13:00;17:00". A day without a line stays unknown. */
function pointHours(point: Record<string, unknown>, readAt: Date): PickupHours | null {
  const lines = Array.isArray(point.openHours) ? point.openHours.map((line) => clean(line, 80).split(';')) : [];
  const week = WEEKDAYS.map((weekday): DayHours | null => {
    const listed = lines.filter(([day]) => day === weekday);
    if (listed.length !== 1) return null;
    const [, from, until, from2, until2] = listed[0]!;
    return dayHours(from2 || until2 ? [[from, until], [from2, until2]] : [[from, until]]);
  });
  return pickupHours({ time_zone: pointTimeZone(point.country, point.zipCode), read_at: readAt.toISOString(), week });
}

export function parsePpl(payload: unknown, rawNumber: string, readAt = new Date()): CarrierResult {
  const number = normalizePplNumber(rawNumber);
  if (!isRecord(payload)) throw new SchemaError(PPL);
  if (typeof payload.shipmentId !== 'string' || payload.shipmentId.trim() !== number) {
    throw new SchemaError(PPL, 'PPL returned a different parcel');
  }
  const rows = payload.events;
  if (!Array.isArray(rows) || rows.length > MAX_SCANS) throw new SchemaError(PPL, 'PPL returned an invalid scan list');
  if (!rows.length) throw new IndeterminateError(PPL, 'PPL returned no parcel history');
  // The service lists scans oldest first. Newest first, by instant when every
  // scan has one; otherwise in the service's order.
  const parsed = rows.map(scan).reverse();
  if (parsed.every(item => item.timestamp !== null)) parsed.sort((left, right) => right.timestamp! - left.timestamp!);
  const seen = new Set<string>();
  const scans = parsed.filter(item => {
    const key = JSON.stringify(item.event);
    return seen.has(key) ? false : (seen.add(key), true);
  });
  const events = scans.map(item => item.event);
  const latest = events[0]!;
  // From a return scan on, the parcel travels back and cannot be delivered
  // again: its scans are the way back, and a later delivery hands it to its sender.
  const back = readReturnLeg(events, event => event.return_state === 'under_way');
  // Payment steps and codes the map does not know leave the last milestone in place.
  const staged = events.filter(event => event.stage);
  const stage = staged[0]?.stage as Stage | undefined;
  const delivery = stage === 'delivered' ? staged.findIndex(event => event.stage === 'delivered') : -1;
  // A ParcelShop or ParcelBox holds the parcel, or held it until the delivery
  // that followed: the recipient collected it there.
  const held = stage === 'ready_for_pickup' || (delivery >= 0 && staged[delivery + 1]?.stage === 'ready_for_pickup');
  const holder = held && isRecord(payload.accessPoint) ? payload.accessPoint : {};
  const point = accessPointOf(holder);
  const hours = point && stage === 'ready_for_pickup' ? pointHours(holder, readAt) : null;
  const country = countryCode(holder.country);
  const deliveredAt = delivery >= 0 ? staged[delivery]!.time : undefined;
  const weight = payload.weight;
  const addresses: unknown[] = Array.isArray(payload.addresses) ? payload.addresses : [];
  const sender = clean(addresses.filter(isRecord).find(address => address.type === SENDER)?.name, 160);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: latest.description ?? null,
    last_update: latest.time ?? null,
    expected_delivery: back ? null : estimatedDay(payload, stage, events),
    ...(back ? {} : deliveryWindow(payload, staged[0])),
    ...(sender ? { sender_name: sender } : {}),
    ...(typeof deliveredAt === 'string' ? { delivered_at: deliveredAt } : {}),
    ...(typeof weight === 'number' && Number.isFinite(weight) && weight > 0 && weight < 10_000 ? { weight_kg: weight } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(hours ? { pickup_hours: hours } : {}),
    ...(country ? { destination_country: country } : {}),
    ...partnerHandoff(payload, number),
    ...(events.length > 100 ? { history_truncated: true } : {}),
    events: events.slice(0, 100),
  };
}
