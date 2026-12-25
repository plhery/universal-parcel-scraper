import { DateTime } from 'luxon';
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { withoutInternalRows } from '../../core/result/internalRows.js';
import { collectByDay } from '../../core/result/pickup.js';
import { windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

// Evri's rail codes. A parcel's `trackingListV2` lists the rail it is on;
// a customer return runs 0, 2, 4, A: 4 is its way back to the retailer, an exception on
// a parcel sent back to its sender, and A its arrival there. A parcel sent to a ParcelShop or locker
// waits on 4_SHOP or 4_LOCKER, which Evri's page calls awaiting collection,
// and 5_SHOP is its collection.
const STAGES = new Map<string, Stage>([
  ['0', 'registered'], ['1', 'registered'], ['2', 'in_transit'], ['3', 'in_transit'], ['4', 'exception'], ['A', 'returned'],
  ['4_COURIER', 'out_for_delivery'], ['5_COURIER', 'delivered'],
  ['4_SHOP', 'ready_for_pickup'], ['4_LOCKER', 'ready_for_pickup'], ['5_SHOP', 'delivered'],
]);

// Tracking points that their rail code files too broadly: a drop-off or
// collection is the acceptance, the round to a ParcelShop or locker ("will be delivered to your
// chosen ParcelShop or locker today") is on the depot's rail, and a courier's failed visit stays on the
// out-for-delivery rail. The collection rails are never refined: a
// ParcelShop arrival there is the parcel waiting for its recipient.
const POINTS = new Map<string, Stage>([
  ['ACCEPTED_BY_HERMES', 'accepted'], ['ARRIVED_PARCELSHOP', 'accepted'], ['RECEIVED_PARCELSHOP', 'accepted'],
  ['COLLECTED_BY_EVRI', 'accepted'], ['DELIVERING_TO_PARCELSHOP', 'out_for_delivery'],
  ['QUADIENT_LOCKER_DROPOFF', 'accepted'], ['PROCESSING_RETURN', 'exception'],
  ['COURIER_REATTEMPT_CUSTOMER_NOT_AVAILABLE', 'failed_attempt'], ['REDELIVER_WORKDAY_COURIER', 'failed_attempt'],
]);

// Notices on the 6_INFO rail, where Evri also files some of the delay notices it gives on the
// parcel's own rail. A day without a delivery, the parcel going out again the next working day,
// is transit, and so is a delay ("we're working to get it on its way on the next working day",
// "we'll update your tracking when it's on the way on the next working day"); a fraud flag on the
// record moves nothing. A courier's visit that did not deliver (`NOT_DELIVERED_`, such as a business
// found closed) is a failed attempt, as on the courier rail, and so is the courier's "unable to deliver your parcel
// today" filed there after a delivery window (`REDELIVER_WORKDAY_COURIER`). A collection the courier missed, to be
// tried again the next working day, leaves the parcel with the sender, as on rails 0 and 1. Other
// points there stay unstaged.
const INFO_POINTS = new Map<string, Stage>([
  ['DELAY_ASAP', 'in_transit'], ['DELAY_ONEDAY', 'in_transit'], ['DELAY_ONEDAY_B', 'in_transit'], ['DELAY_ONEDAY_F', 'in_transit'], ['DELAY_FIX_NWD', 'in_transit'],
  ['DELAY_WORKING_ON_IT', 'in_transit'], ['DELAY_EVENT', 'in_transit'],
  ['RE_ATTEMPT_NOT_WITHIN_GEOFENCE', 'in_transit'],
  ['REDELIVER_WORKDAY_COURIER', 'failed_attempt'],
  ['RECOLLECT_WORKDAY', 'registered'],
  ['POTENTIAL_FRAUD', 'pending'],
  // The sender asked for the parcel back, on its way or after the courier took it out: it goes back, as rail 4's points.
  ['RETURN_SENDER_REQUESTED', 'exception'], ['STOP_AND_RETURN', 'exception'],
]);

// A flag Evri keeps on its record, "Potential Fraud Event", which names no step and can come after the delivery.
const FRAUD_FLAG = '6_INFO/POTENTIAL_FRAUD';

// The points on which the sender has the parcel back before its delivery. Evri marks it a return from then on, as it does a customer's own.
const ASKED_BACK = new Set(['6_INFO/RETURN_SENDER_REQUESTED', '6_INFO/STOP_AND_RETURN']);

function stageOf(stageCode: string, pointCode: string): Stage | undefined {
  if (stageCode === '6_INFO') return INFO_POINTS.get(pointCode) ?? (pointCode.startsWith('NOT_DELIVERED_') ? 'failed_attempt' : undefined);
  const rail = STAGES.get(stageCode);
  if (!rail) return undefined;
  if (rail === 'ready_for_pickup' || stageCode === '5_SHOP') return rail;
  if (rail === 'out_for_delivery' && pointCode.startsWith('NOT_DELIVERED_')) return 'failed_attempt';
  // A delay notice ends the round: the parcel goes out again the next working day, as on the other rails.
  if (rail === 'out_for_delivery' && pointCode.startsWith('DELAY_')) return 'in_transit';
  return POINTS.get(pointCode) ?? rail;
}

/** A scan's provider code: its rail, a slash, then its tracking point (`4_SHOP/ARRIVED_PARCELSHOP`). */
function scanCode(stageCode: string, pointCode: string): string {
  return `${stageCode}/${pointCode}`;
}

/** The stage a scan's provider code gives it, as the parser stages the scan; undefined for a code without its rail. */
export function evriUkCodeStage(code: string): Stage | undefined {
  const slash = code.indexOf('/');
  return slash > 0 ? stageOf(code.slice(0, slash), code.slice(slash + 1)) : undefined;
}

const ZONE = 'Europe/London';

/** The wording that alone says a delivery, for a row stored without its rail code. */
export const EVRI_UK_DELIVERED = 'Delivered';

// Who took a delivered parcel, as Evri's words name them.
const TAKER = /\b(?:signed (?:for )?by|collected by)\s*:?\s*(\S.*?)[.\s]*$/i;
// Where a delivery's point says the parcel is, in the words of the scan that carries it.
const PLACES = new Map([
  ['LEFT_PORCH', 'Porch'], ['LEFT_GARAGE', 'Garage'], ['LEFT_SHED', 'Shed'], ['DELIVERED_OUTBUILDING', 'Outbuilding'],
  ['DELIVERED_LETTERBOX', 'Letterbox'], ['DELIVERED_SECURED', 'Secure location'], ['SIGNED_NEIGHBOUR', 'Neighbour'],
]);

export function normalizeEvriUkNumber(raw: string): string {
  const number = raw.toUpperCase().replace(/[\s-]/g, '');
  if (!/^[A-Z0-9]{16}$/.test(number)) throw new InvalidInputError('Evri UK', 'Evri UK requires a 16-character parcel barcode');
  return number;
}

export function evriUkTrackingUrl(raw: string): string {
  return `https://www.evri.com/track/parcel/${normalizeEvriUkNumber(raw)}/details`;
}

function scanTime(raw: unknown) {
  const text = cleanScalar(raw, 64);
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-](?:(?:0\d|1[0-3]):?[0-5]\d|14:?00))$/i.test(text)
    ? explicitOffsetTime(text) : null;
}

/**
 * The window a scan announces, on the British clock its wording uses: its slot
 * within one day, its days across several.
 */
function deliveryWindow(eta: unknown): WindowEstimate | null {
  if (!isRecord(eta)) return null;
  const start = scanTime(eta.start);
  const end = scanTime(eta.end);
  if (!start || !end || end.timestamp < start.timestamp) return null;
  const british = (timestamp: number) => DateTime.fromMillis(timestamp, { zone: ZONE }).toFormat('yyyy-MM-dd HH:mm');
  return windowEstimate(british(start.timestamp), british(end.timestamp));
}

/**
 * The account Evri names as the sender. A consumer-to-consumer parcel can name
 * a private person, and a customer return names the retailer it goes back to.
 */
function senderName(parcel: Record<string, unknown>): string | null {
  if (parcel.c2cClient !== false || parcel.returnParcel !== false || !isRecord(parcel.sender)) return null;
  return cleanScalar(parcel.sender.displayName, 120) || null;
}

/**
 * Whether a parcel URN names the whole barcode. Evri keys a parcel's URN by its
 * parcel id, a barcode and the day that barcode was issued.
 */
export function evriUkUrnNames(urn: unknown, number: string): urn is string {
  if (typeof urn !== 'string') return false;
  const parts = urn.split(':');
  return parts.length === 7 && parts.slice(0, 4).join(':') === 'urn:parcel_id:barcode:date' && /^\d{1,30}$/.test(parts[4]!)
    && parts[5] === number && /^\d{4}-\d{2}-\d{2}$/.test(parts[6]!);
}

/** The anonymous feed's scans, and its recipient when it names one; ownership fields are unnecessary. */
export function parseEvriUk(payload: unknown, raw: string, expectedUrn?: string): CarrierResult {
  const number = normalizeEvriUkNumber(raw);
  if (!isRecord(payload) || !Array.isArray(payload.results) || !Array.isArray(payload.failures)) {
    throw new SchemaError('Evri UK', 'Evri UK returned invalid parcel history');
  }
  if (payload.failures.length || payload.results.length === 0) throw new IndeterminateError('Evri UK', 'Evri UK could not confirm parcel history');
  if (payload.results.length !== 1 || !isRecord(payload.results[0])) throw new SchemaError('Evri UK', 'Evri UK returned ambiguous parcel history');
  const parcel = payload.results[0];
  const identifiers = parcel.parcelIdentifiers;
  if (!Array.isArray(identifiers) || identifiers.length > 50
    || !identifiers.every(id => isRecord(id) && typeof id.type === 'string' && typeof id.value === 'string')) {
    throw new SchemaError('Evri UK', 'Evri UK did not return the requested parcel');
  }
  const barcodes = identifiers.filter(id => isRecord(id) && id.type === 'BARCODE');
  // A relabelled parcel, such as a customer return whose label replaces the code
  // its request issued, lists only its current barcode. The URN the whole barcode
  // asked resolved to still binds its history.
  if (!barcodes.length || (expectedUrn === undefined
    ? barcodes.some(id => !isRecord(id) || id.value !== number)
    : !evriUkUrnNames(expectedUrn, number) || parcel.uniqueId !== expectedUrn)) {
    throw new SchemaError('Evri UK', 'Evri UK did not return the requested parcel');
  }
  if (!Array.isArray(parcel.trackingEvents) || parcel.trackingEvents.length > 500) throw new SchemaError('Evri UK', 'Evri UK returned invalid tracking events');
  if (!parcel.trackingEvents.length) throw new IndeterminateError('Evri UK', 'Evri UK returned no parcel activity');
  const read: CarrierEvent[] = [];
  const windows = new Map<CarrierEvent, WindowEstimate>();
  const seen = new Set<string>();
  for (const rawEvent of parcel.trackingEvents) {
    if (!isRecord(rawEvent) || !isRecord(rawEvent.trackingPoint) || !isRecord(rawEvent.trackingStage)) {
      throw new SchemaError('Evri UK', 'Evri UK returned invalid tracking events');
    }
    const description = cleanScalar(rawEvent.trackingPoint.description);
    const code = cleanScalar(rawEvent.trackingPoint.trackingPointCode, 64);
    const stageCode = cleanScalar(rawEvent.trackingStage.trackingStageCode, 64);
    if (!description || !code || !stageCode) throw new SchemaError('Evri UK', 'Evri UK returned invalid tracking events');
    const stage = stageOf(stageCode, code);
    const time = scanTime(rawEvent.dateTime);
    const clock = cleanScalar(rawEvent.dateTime, 64);
    const event: CarrierEvent = {
      ...(time ? { time: time.iso } : clock ? { provider_time_text: clock } : {}),
      description,
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
      ...(stage === 'exception' || stage === 'returned' ? { provider_leg: 'return' } : {}),
      provider_code: scanCode(stageCode, code),
      provider_stage_code: stageCode,
    };
    const identity = JSON.stringify([time?.iso ?? clock, code, description]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    read.push(event);
    const window = stage === 'out_for_delivery' ? deliveryWindow(rawEvent.eta) : null;
    if (window) windows.set(event, window);
  }
  const events = withoutInternalRows(read, event => event.provider_code === FRAUD_FLAG);
  if (!events.some(event => event.time)) throw new IndeterminateError('Evri UK', 'Evri UK returned no dated parcel activity');
  if (events.every(event => event.time)) events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  // Only the way back to the sender is an exception here, from the sender's request on. A customer's own return is simply on its way.
  if (parcel.returnParcel === true) {
    const asked = events.findIndex(event => ASKED_BACK.has(event.provider_code!));
    for (const event of events.slice(asked + 1)) {
      if (event.stage !== 'exception') continue;
      event.stage = 'in_transit';
      if (asked >= 0) delete event.provider_leg;
    }
  }
  // Evri's "We've collected your parcel" after a courier's round is the parcel on its way again, not the sender's hand-over.
  const round = events.map(event => event.stage).lastIndexOf('out_for_delivery');
  for (const event of round < 0 ? [] : events.slice(0, round)) if (event.stage === 'accepted') event.stage = 'in_transit';
  const newest = events[0]!;
  // A notice that moves nothing leaves the stage to the scan before it.
  const current = events.find(event => event.stage !== 'pending') ?? newest;
  const stage = current.stage as Stage | undefined;
  const sender = senderName(parcel);
  const taker = stage === 'delivered' ? clean(TAKER.exec(current.description ?? '')?.[1], 120) : '';
  // A customer's return names the retailer it goes back to as its recipient too.
  const recipient = isRecord(parcel.recipient) && parcel.returnParcel !== true ? parcel.recipient : {};
  const receiver = cleanScalar(recipient.name, 160);
  const address = cleanScalar(recipient.deliveryAddress, 300);
  const service = isRecord(parcel.service) ? clean(parcel.service.serviceType, 80) : '';
  // The courier on the round or, once delivered, the one who brought it; a photo, a rating and a staff number stand beside the name.
  const courier = isRecord(parcel.parcelCourier) && isRecord(parcel.parcelCourier.courier) ? cleanScalar(parcel.parcelCourier.courier.displayName, 120) : '';
  const place = stage === 'delivered' ? PLACES.get(current.provider_code!.split('/')[1]!) : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown', ...(stage ? { current_stage: stage } : {}),
    last_status_text: newest.description ?? null, last_update: newest.time ?? null,
    // Only the window of the scan that sets the stage holds: a later scan replaces or withdraws it.
    ...(windows.get(current) ?? { expected_delivery: null }),
    ...(stage === 'delivered' && current.time ? { delivered_at: current.time } : {}),
    ...(isRecord(parcel.collection) ? collectByDay(stage, parcel.collection.collectionExpiryDate) : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(taker ? { signed_by: taker } : {}),
    ...(courier ? { courier_name: courier } : {}),
    ...(place ? { delivery_note: place } : {}),
    ...(service ? { service_name: service } : {}),
    events: events.slice(0, 100),
    ...(events.length > 100 ? { history_truncated: true } : {}),
    tracking_url: evriUkTrackingUrl(number), tracking_source: 'structured-web-response',
  };
}
