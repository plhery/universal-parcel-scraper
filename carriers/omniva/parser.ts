import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import { countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { isOmnivaNotice, omnivaEventStage, omnivaState, RETURN_CANCELLED, RETURN_STARTS } from './status.js';

export const PROVIDER = 'Omniva';
// A long history is a few tens of kilobytes.
export const OMNIVA_MAX_BYTES = 512_000;

const MAX_ROWS = 500;
const MAX_EVENTS = 100;
const CODE = /^[A-Z][A-Z0-9_]{1,79}$/;

/**
 * Omniva tracks UPU S10 items, its own and those from other posts, and its
 * parcel ids: JJEE and seventeen digits, or JJEE, three letters and eleven
 * digits. Its Lithuanian tracker also answered ZA and eight digits.
 */
export function normalizeOmnivaNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (/^JJEE(?:\d{17}|[A-Z]{3}\d{11})$/.test(number) || /^ZA\d{8}$/.test(number) || isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Omniva tracks S10 item codes and its JJEE parcel ids');
}

// Omniva's own and its partners' sites, by their service point type. Other
// types are a sender's or recipient's address or a home letterbox.
const PLACES = new Set(['PARCEL_MACHINE', 'POST_OFFICE', 'POST_STATION', 'PICK_UP_POINT', 'PARTNER_PICK_UP_POINT', 'PARCEL_BOX',
  'DISTRIBUTION_POINT', 'LOGISTIC_CENTER', 'WORKSTATION', 'IMPC', 'WAREHOUSE', 'SUPPORT_POINT']);
// The sites a recipient collects an item from.
const PICKUP = new Set(['PARCEL_MACHINE', 'POST_OFFICE', 'POST_STATION', 'PICK_UP_POINT', 'PARTNER_PICK_UP_POINT', 'PARCEL_BOX']);

interface Place { readonly name: string; readonly type: string; readonly zip: string }

// The recipient's own address, chosen for a courier delivery.
const RECIPIENT_ADDRESS = 'CUSTOMER_DELIVERY_PREFERENCE';
// A customer's own address at a scan: the sender's before the courier's round, the recipient's on it.
const CLIENT = 'CLIENT';

/** The street and postcode of a customer's address of this type. */
function customerAddress(value: unknown, type: string): string {
  if (!isRecord(value) || clean(value.servicePointTypeCode, 64) !== type) return '';
  return [clean(value.locationName, 160), clean(value.zip, 16)].filter(Boolean).join('\n');
}

// The parameter that holds a failed delivery's reason code, by its two names.
const REASON_PARAMETERS: ReadonlySet<unknown> = new Set(['TASK_EVENT_REASON_CODE', 'TASK_EVENT_REASON_CODE_ID']);
// Reason codes that do not say enough by themselves, as the trackers' dictionary words them.
const REASONS: ReadonlyMap<string, string> = new Map([
  ['NOT_AVAILABLE', 'recipient not available'],
  ['NO_CONTACT', 'unable to contact the recipient'],
  ['LATER', 'recipient requested later delivery'],
  ['WONT_TAKE', 'recipient refused the shipment'],
  ['REQ_OF_RECEIVER', 'at the request of the recipient'],
  ['REQ_OF_SENDER', 'at the request of the sender'],
  ['NOT_PAYED', 'awaiting payment of charges'],
  ['NOT_CUSTOMS_REQ', 'shipment does not meet customs requirements'],
  ['INCORRECT_DOC', 'incomplete documentation'],
  ['DAMAGED', 'shipment is damaged'],
]);

/** Why a delivery failed: the reason code beside the scan, `RECIPIENT_NOT_HOME`, in plain words. */
function failureReason(parameters: unknown): string {
  const reason = (Array.isArray(parameters) ? parameters : []).slice(0, 20)
    .find(parameter => isRecord(parameter) && REASON_PARAMETERS.has(parameter.name)) as Record<string, unknown> | undefined;
  const code = clean(reason?.value, 80);
  return REASONS.get(code) ?? (/^[A-Z]+(?:_[A-Z]+)+$/.test(code) ? code.replaceAll('_', ' ').toLowerCase() : '');
}

/** A site's English name, else its own, as the trackers show it, with its postcode. */
function placeOf(value: unknown): Place | null {
  if (!isRecord(value)) return null;
  const type = clean(value.servicePointTypeCode, 64);
  if (!PLACES.has(type)) return null;
  const english = isRecord(value.translations) && isRecord(value.translations.en) ? clean(value.translations.en.name, 160) : '';
  const name = english || clean(value.locationName, 160);
  // A sorting workstation can carry an internal code, such as IPS_GENERAL, for a name.
  return name && !/^[A-Z0-9]+(?:_[A-Z0-9]+)+$/.test(name) ? { name, type, zip: clean(value.zip, 16) } : null;
}

/** The site an item waits at: its name, then its postcode. */
const pointOf = (place: Place | null | undefined) => place ? [place.name, place.zip].filter(Boolean).join('\n') : '';

/** The addresses in Omniva's public list of its parcel machines and post offices, by postcode, which no two of them share. */
export function parseOmnivaPoints(payload: unknown): Map<string, { word: string; address: string }> {
  if (!Array.isArray(payload)) throw new SchemaError(PROVIDER, 'Omniva returned an unusable list of points');
  const points = new Map<string, { word: string; address: string }>();
  for (const row of payload.slice(0, 10_000)) {
    if (!isRecord(row)) continue;
    const [zip, name, county, parish, place, street, house, number, flat] = ['ZIP', 'NAME', 'A1_NAME', 'A2_NAME', 'A3_NAME', 'A5_NAME', 'A6_NAME',
      'A7_NAME', 'A8_NAME'].map(field => clean(row[field], 160));
    // Estonia's list gives a town's district where the others give the town.
    const town = place && !/\blinnaosa$/.test(place) ? place : parish || place || county;
    if (!zip || !name || !town) continue;
    const line = street ? [street, [number, flat].filter(Boolean).join('-')].filter(Boolean).join(' ') : house;
    points.set(zip, { word: firstWord(name), address: [line, `${zip} ${town}`].filter(Boolean).join('\n') });
  }
  return points;
}

const firstWord = (name: string) => (name.split(/\s/, 1)[0] ?? '').toLowerCase();

/** The site an item waits at with its street and town, when the list's entry for its postcode carries its name, whose last words each language has its own way. */
export function omnivaPointAddress(points: ReturnType<typeof parseOmnivaPoints>, point: string): string | null {
  const [name = '', zip = ''] = point.split('\n');
  const listed = points.get(zip);
  return listed && listed.word === firstWord(name) ? `${name}\n${listed.address}` : null;
}

interface Scan {
  readonly event: CarrierEvent; readonly at: number; readonly code: string; readonly place: Place | null; readonly index: number;
  /** The customer's address the scan was made at. */
  readonly address: string;
}

// The UPU event Omniva writes for the sending post once a cross-border item
// waits for collection, without a site and worded for a post office, and
// Omniva's own scans of an item arriving at the site it is collected from.
const UPU_AWAITING = 'TRT_SHIPMENT_EDH';
const AWAITING = new Set(['TRT_SHIPMENT_STORED_IN_PM', 'TRT_SHIPMENT_ARRIVED_TO_FINAL_PO']);
// It followed Omniva's own scan by a tenth of a second; within minutes it still repeats it.
const UPU_COPY_MS = 15 * 60_000;
// A cross-border item's departure is written twice at one instant: the UPU event, and a freight copy without a site.
const UPU_DEPARTURE = 'TRT_SHIPMENT_EMC';
const FREIGHT_DEPARTURE = 'CARGO_SHIPMENT_DEPARTED_FROM_TRANSIT_HUB';

/**
 * The tracking service's reply for one number: its scans in no set order,
 * each with an event code, English wording and a UTC clock, and the item's
 * state. A number it does not know comes back as an empty object.
 */
export function parseOmniva(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizeOmnivaNumber(rawNumber);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'Omniva did not return a shipment');
  if (!Object.keys(payload).length) throw new NotFoundError(PROVIDER);
  if (typeof payload.shipmentBarcode !== 'string' || payload.shipmentBarcode.trim().toUpperCase() !== number) {
    throw new SchemaError(PROVIDER, 'Omniva answered for a different shipment');
  }
  const rows = payload.events ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Omniva returned an invalid shipment history');
  const stateCode = clean(payload.currentStateCode, 80);
  if (stateCode && !CODE.test(stateCode)) throw new SchemaError(PROVIDER, 'Omniva returned an invalid shipment state');

  const read: Scan[] = [];
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Omniva returned an invalid scan');
    const code = clean(row.eventCode, 80);
    const at = explicitOffsetTime(row.eventDate);
    if (!CODE.test(code) || !at) throw new SchemaError(PROVIDER, 'Omniva returned a scan without a code or clock');
    const place = placeOf(row.location);
    const wording = clean(row.eventName, 300) || code;
    const reason = omnivaEventStage(code) === 'failed_attempt' ? failureReason(row.eventParameters) : '';
    const event: CarrierEvent = { time: at.iso, description: reason ? `${wording} (${reason})` : wording, provider_code: code,
      ...(place ? { location: [place.name, place.zip].filter(Boolean).join(', ') } : {}) };
    const identity = JSON.stringify(event);
    if (seen.has(identity)) return;
    seen.add(identity);
    read.push({ event, at: at.timestamp, code, place, index, address: customerAddress(row.location, CLIENT) });
  });
  // Omniva's own scan of the site stands for the UPU event that repeats it, and the UPU departure for its freight copy.
  const repeats = (scan: Scan) => !scan.place && read.some(own => scan.code === UPU_AWAITING
    ? AWAITING.has(own.code) && own.place && Math.abs(scan.at - own.at) <= UPU_COPY_MS
    : scan.code === FREIGHT_DEPARTURE && own.code === UPU_DEPARTURE && own.at === scan.at);
  const scans = read.filter(scan => !repeats(scan));
  // Newest first; scans at the same instant follow the reply's order, reversed.
  scans.sort((left, right) => right.at - left.at || right.index - left.index);

  // Oldest first: a notice keeps the stage of the scan before it, and the
  // scans after a return started are the way back to the sender. The reply
  // flags a return even when its history no longer holds the scan that started
  // it: a delivery is the sender's then, and no other scan is known to be.
  const returnFlag = payload.returningShipment === true;
  const flagOnly = returnFlag && !scans.some(scan => RETURN_STARTS.has(scan.code));
  let returning = false;
  let previous: Stage | undefined;
  for (const scan of [...scans].reverse()) {
    if (RETURN_STARTS.has(scan.code)) returning = true;
    else if (scan.code === RETURN_CANCELLED) returning = false;
    if (isOmnivaNotice(scan.code)) {
      if (previous) Object.assign(scan.event, { stage: previous, stage_source: 'none' });
      continue;
    }
    const mapped = omnivaEventStage(scan.code);
    const back = returning || (flagOnly && mapped === 'delivered');
    if (mapped) Object.assign(scan.event, back ? onReturnLeg(mapped) : { stage: mapped }, { stage_source: 'carrier_map' });
    if (RETURN_STARTS.has(scan.code)) scan.event.return_state = 'under_way';
    else if (scan.code === RETURN_CANCELLED) scan.event.return_state = 'called_off';
    previous = scan.event.stage as Stage | undefined;
  }
  const events = scans.map(scan => scan.event);

  const state = stateCode ? omnivaState(stateCode) : undefined;
  // The trackers headline the state. A delivered state on a return is the sender's collection.
  const stateStage = state?.stage === 'delivered' && returnFlag ? 'returned' : state?.stage;
  const decider = scans.find(scan => !isOmnivaNotice(scan.code)) ?? scans[0];
  if (!decider && !stateCode) throw new IndeterminateError(PROVIDER, 'Omniva returned a shipment without a state or scans');
  const stage = (decider?.event.stage as Stage | undefined) ?? stateStage;
  const fromState = Boolean(stage) && !decider?.event.stage;

  // The site an item waits at is its pickup point; a delivered item was
  // collected there when it was delivered at one, or waited there last. The
  // recipient's chosen site stands in while the scan names none. A return's
  // site is the sender's.
  const deliveryPlace = placeOf(payload.deliveryLocation);
  let point = '';
  if (!returning && !returnFlag) {
    if (stage === 'ready_for_pickup') {
      point = pointOf(decider?.place && PICKUP.has(decider.place.type) ? decider.place : deliveryPlace && PICKUP.has(deliveryPlace.type) ? deliveryPlace : null);
    } else if (stage === 'delivered' && decider) {
      const earlier = scans.slice(scans.indexOf(decider) + 1);
      const waited = lastMovement(earlier.map(scan => scan.event)) === 'ready_for_pickup'
        ? earlier.find(scan => scan.event.stage === 'ready_for_pickup' && !isOmnivaNotice(scan.code))?.place : null;
      point = pointOf([decider.place, waited].find(place => place && PICKUP.has(place.type)));
    }
  }
  const destination = isRecord(payload.deliveryLocation) ? countryCode(payload.deliveryLocation.countryCode) : null;
  // The address the courier delivers to, or tried to.
  const address = customerAddress(payload.deliveryLocation, RECIPIENT_ADDRESS)
    || (scans.find(scan => scan.address && ['delivered', 'failed_attempt', 'out_for_delivery'].includes(scan.event.stage ?? ''))?.address ?? '');
  const delivered = stage === 'delivered' && decider?.event.stage === 'delivered' ? decider.event.time : undefined;
  // An old item's history keeps only its delivery.
  const trimmed = events.length > 0 && events.every(event => event.stage === 'delivered' || event.stage === 'returned');

  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: fromState ? 'carrier_map' : decider!.event.stage_source } : {}),
    last_status_text: decider?.event.description ?? state?.wording ?? stateCode,
    ...(events.length ? {} : { provider_code: stateCode, summary_only: true }),
    last_update: events[0]?.time ?? null,
    expected_delivery: null,
    ...(delivered ? { delivered_at: delivered } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(address ? { receiver_address: address } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS || trimmed ? { history_truncated: true } : {}),
  };
}
