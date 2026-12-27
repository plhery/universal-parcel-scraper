
import { DateTime } from 'luxon';
import { lookupBudget, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { amazonShippingOrigin, amazonShippingUrl } from '../../core/catalog/index.js';
import { isAmazonTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { waitingReason } from '../../core/result/waitingReason.js';
import { announcedReturn, onReturnLeg, returnLegStage } from '../../core/status/returnLeg.js';
import { cleanScalar, decodeText, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { classifyStatus, CUSTOMER_UPDATE, DELAYED, RETURN_LABEL, RETURNED, RETURNING, startsReturn, statusKey, UNDELIVERABLE, type ClassifiedStatus } from './status.js';

const PROVIDER = 'Amazon Shipping';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2_000_000;
// Amazon's robot check, which can stand in for the tracker's reply.
const CAPTCHA = /\/errors\/validateCaptcha|opfcaptcha|api-services-support@amazon\.com/i;
const MAX_EVENTS_TO_INSPECT = 500;
const MAX_EVENTS_TO_RETURN = 100;

export { amazonShippingStatus } from './status.js';

interface ParsedDate {
  iso: string;
  timestamp: number;
}

interface ParsedEvent {
  event: CarrierEvent;
  classified: ClassifiedStatus;
  /** Why the delivery failed or was given up, when the scan's code says it. */
  reason: string | undefined;
  timestamp: number;
  /** A facility departure, by its event code or string id. */
  departure: boolean;
}

const VAN_DEPARTURE: ClassifiedStatus = { status: 'out_for_delivery', stage: 'out_for_delivery', description: 'Out for delivery' };

export interface AmazonShippingOptions {
  timeoutMs?: number;
  /** Test seam; production uses the global fetch. */
  fetcher?: typeof fetch;
  userAgent?: string;
}

/** A confirmed absence, with a public reason consumers can inspect. */
export class AmazonShippingNotFoundError extends NotFoundError {
  constructor(provider = PROVIDER) {
    super(provider, undefined, { reason: 'shipment_not_found' });
    this.name = 'AmazonShippingNotFoundError';
  }
}

/**
 * Amazon recognizes the shipment but will not serve its history any more.
 * A definite answer that still yields no usable tracking data, so it maps to
 * the taxonomy's `indeterminate` kind. The host narrows on this class with
 * `instanceof` to store the history-expired marker and stop scheduling syncs.
 */
export class AmazonShippingHistoryExpiredError extends IndeterminateError {
  constructor(provider = PROVIDER) {
    super(provider, `${provider} tracking history has expired`, { reason: 'history_expired' });
    this.name = 'AmazonShippingHistoryExpiredError';
  }
}

function eventKey(raw: JsonObject): string {
  const summary = isRecord(raw.statusSummary) ? raw.statusSummary : {};
  return [summary.localisedStringId, raw.eventCode, raw.subReasonCode]
    .map(statusKey)
    .join(' ');
}

/**
 * Where a delivery was left, from the delivery's `subReasonCode`: Amazon Shipping's documented
 * detail codes (DeliveredToMailSlot and the like), which the tracker writes in upper snake case
 * (DELIVERED_TO_MAIL_SLOT). Its page names the place beside the delivery.
 */
const DELIVERED_PLACES: ReadonlyMap<string, string> = new Map([
  ['deliveredtomailslot', 'Delivered to the letterbox'],
  ['deliveredtoporch', 'Delivered to the front porch or front door'],
  ['deliveredtoreardoor', 'Delivered to the rear porch or rear door'],
  ['deliveredtoneighbor', 'Delivered to a neighbour'],
  ['deliveredtoreceptionist', 'Delivered to reception'],
  ['deliveredtomailroom', 'Delivered to the mailroom'],
  ['deliveredtogarage', 'Delivered to the garage'],
  ['deliveredtogarden', 'Delivered to the garden'],
  ['deliveredtogreenhouse', 'Delivered to the greenhouse'],
  ['deliveredtoshed', 'Delivered to the shed'],
  ['deliveredtobehindwheeliebin', 'Delivered behind the wheelie bin'],
]);

/**
 * Why a delivery failed or was given up, from the scan's `subReasonCode`: the same documented detail
 * codes, in the words of their list. The last two are the summary's `reasonCode`, as the page reads it.
 */
const REASONS: ReadonlyMap<string, string> = new Map([
  ['businessclosed', 'The business was closed'],
  ['customerunavailable', 'The recipient was unavailable'],
  ['paymentnotready', 'Cash was not available from the recipient'],
  ['otpnotavailable', 'The recipient did not have the PIN available'],
  ['unabletoaccess', "The recipient's location could not be accessed"],
  ['unabletocontactrecipient', 'The recipient could not be contacted to coordinate the delivery'],
  ['damaged', 'The shipment was damaged'],
  ['incorrectitems', 'The shipment contains the incorrect item'],
  ['notrequired', 'The recipient did not want the shipment'],
  ['rejected', 'The recipient refused to accept the shipment'],
  ['cancelledbyrecipient', 'The shipment was cancelled by the recipient'],
  ['addressnotfound', 'The address was missing or incorrect'],
  ['hazmatshipment', 'The shipment is non-compliant hazardous material'],
  ['swapackageisdamaged', 'The shipment was damaged'],
  ['swaunabletolocateaddress', 'The address could not be located'],
]);

function eventDescription(key: string, classified: ClassifiedStatus, subReason: unknown): string {
  if (classified.stage === 'delivered') return DELIVERED_PLACES.get(statusKey(subReason)) ?? classified.description;
  if (key.includes('creationconfirmed')) return 'Shipment information received';
  if (key.includes('pickupdone') || key.includes('detailpickedup')) return 'Shipment picked up';
  // Out-for-delivery scans carry the string id of the delivery centre's arrival; the code decides.
  if (classified.stage !== 'in_transit') return classified.description;
  // Amazon reads the final hub as "the final hub/delivery station".
  if (key.includes('arrivedatdeliverycenter') || key.includes('arrivedatfinalhub')) return 'Arrived at delivery center';
  if (key.includes('arrivedatsortcenter')) return 'Arrived at sorting center';
  if (key.includes('departed')) return 'Departed facility';
  return classified.description;
}

/**
 * Clock policy, deliberately not one of `core/time`'s helpers: the tracker
 * mixes ISO-8601, RFC 2822 and US long-form dates. A value without an offset
 * is UTC on every host: the tracker promises US deliveries for 3 AM, the
 * evening before in every US zone.
 */
function parseDate(value: unknown): ParsedDate | null {
  const raw = cleanScalar(value, 100);
  if (!raw) return null;
  const candidates = [
    DateTime.fromISO(raw, { setZone: true, zone: 'UTC' }),
    DateTime.fromRFC2822(raw, { setZone: true }),
    ...[
      'LLL d, yyyy, h:mm:ss a',
      'LLL d, yyyy, h:mm a',
      'LLLL d, yyyy, h:mm:ss a',
      'LLLL d, yyyy, h:mm a',
    ].map((format) => DateTime.fromFormat(raw, format, { locale: 'en-US', zone: 'UTC' })),
  ];
  const parsed = candidates.find((candidate) => candidate.isValid);
  if (!parsed) return null;
  const iso = parsed.toISO({ suppressMilliseconds: true });
  return iso ? { iso, timestamp: parsed.toMillis() } : null;
}

function parseSerializedRecord(value: unknown, field: string, provider: string): JsonObject {
  if (isRecord(value)) return value;
  if (typeof value !== 'string' || !value.trim()) {
    throw new SchemaError(provider, `${provider} returned an invalid ${field}`);
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (isRecord(parsed)) return parsed;
  } catch (error) {
    throw new SchemaError(provider, `${provider} returned an invalid ${field}`, { cause: error });
  }
  throw new SchemaError(provider, `${provider} returned an invalid ${field}`);
}

function optionalSerializedRecord(value: unknown, field: string, provider: string): JsonObject | null {
  if (value == null || value === 'null' || value === '') return null;
  return parseSerializedRecord(value, field, provider);
}

function isNotFoundError(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const key = `${statusKey(value.errorCode)} ${statusKey(value.errorMessage)}`;
  // An Amazon retail order: the public tracker knows it but only the buyer's account may read it.
  return key.includes('trackingidnotfound') || key.includes('invalidtrackingid') || key.includes('invalidoffamazonorder');
}

/**
 * City, region, country and postcode; the same object also carries the street.
 * A region Amazon does not know reads "N/A". Some facility records spell Île-de-France without
 * its accent, or with a lowercase L in place of the I: they are written the one way.
 */
function location(raw: unknown): string {
  if (!isRecord(raw)) return '';
  const values = [raw.city, raw.stateProvince, raw.countryCode, raw.postalCode]
    .map((value) => cleanScalar(value, 100))
    .map((value) => (/^[IlÎ]le[- ]de[- ]France$/i.test(value) ? 'Île-de-France' : value))
    .filter((value, index, all) => value && !/^n\/a$/i.test(value)
      && all.findIndex((candidate) => candidate.toLocaleLowerCase('en-US')
        === value.toLocaleLowerCase('en-US')) === index);
  return values.join(', ').slice(0, 250);
}

/** Who the parcel is for and where, from the reply's `addresses`: the street, then the postcode and town. */
function recipient(value: unknown, provider: string): Pick<CarrierResult, 'receiver_name' | 'receiver_address'> {
  const destination = optionalSerializedRecord(value, 'addresses', provider)?.destination;
  if (!isRecord(destination)) return {};
  const field = (name: string, length = 160) => cleanScalar(destination[name], length);
  const name = field('recipientName');
  const address = [field('addressLine1'), [field('postalCode', 32), field('city')].filter(Boolean).join(' ')].filter(Boolean).join('\n');
  return { ...(name ? { receiver_name: name } : {}), ...(address ? { receiver_address: address } : {}) };
}

/** The place of a delivery, as the tracking page words the reply's `deliveryLocation`. */
const DELIVERY_NOTES: ReadonlyMap<string, string> = new Map([
  ['DELIVERED_TO_PORCH', 'Near the front door or porch'],
  ['DELIVERED_TO_DOORSTEP', 'Near the front door or porch'],
  ['DELIVERED_TO_BEHIND_WHEELIE_BIN', 'Behind the wheelie bin'],
  ['DELIVERED_TO_BOX', 'In the mail box'],
  ['DELIVERED_TO_GARAGE', 'Near the garage'],
  ['DELIVERED_TO_GARDEN', 'Near the garden'],
  ['DELIVERED_TO_GREENHOUSE', 'Near the greenhouse'],
  ['DELIVERED_TO_LOCKER', 'In the locker'],
  ['DELIVERED_TO_MAIL_ROOM', 'In the mail room'],
  ['DELIVERED_TO_MAIL_SLOT', 'In the mail slot'],
  ['DELIVERED_TO_NEIGHBOR', 'With a neighbour'],
  ['DELIVERED_TO_REAR_DOOR', 'Near the rear door'],
  ['DELIVERED_TO_RECEPTIONIST', 'With the receptionist'],
  ['DELIVERED_TO_SAFE_LOCATION', 'In a secure location at the doorstep'],
  ['DELIVERED_TO_SHED', 'Near the shed'],
  ['DELIVERED_TO_STORE', 'At the store'],
]);

/** Who took a delivered parcel and where it was left: the reply's `recipientDetails` and `deliveryLocationDetails`, as the page reads them. */
function handover(payload: JsonObject): Pick<CarrierResult, 'signed_by' | 'delivery_note'> {
  const taker = isRecord(payload.recipientDetails) ? cleanScalar(payload.recipientDetails.recipientName, 160) : '';
  const place = isRecord(payload.deliveryLocationDetails) ? DELIVERY_NOTES.get(String(payload.deliveryLocationDetails.deliveryLocation)) : undefined;
  return { ...(taker ? { signed_by: taker } : {}), ...(place ? { delivery_note: place } : {}) };
}

/** The shop, as the page names it: "Your order from …". A return's names the shop it goes to instead. */
function shop(payload: JsonObject, metadata: JsonObject): Pick<CarrierResult, 'sender_name'> {
  if (payload.shipmentProfileType !== 'OUTBOUND_PROFILE') return {};
  const name = (isRecord(payload.shipperDetails) ? cleanScalar(payload.shipperDetails.shipperName, 160) : '')
    || cleanScalar(metadataValue(metadata, 'shipperName'), 160);
  return name ? { sender_name: name } : {};
}

function providerCode(value: unknown): string {
  const code = cleanScalar(value, 64);
  return /^[A-Za-z0-9_-]+$/.test(code) ? code : '';
}

function eventRecords(value: JsonObject | null): JsonObject[] {
  const events = value?.eventHistory;
  return Array.isArray(events) ? events.filter(isRecord) : [];
}

function parseEvent(raw: JsonObject): ParsedEvent | null {
  const summary = isRecord(raw.statusSummary) ? raw.statusSummary : {};
  const classified = classifyStatus(
    summary.localisedStringId,
    raw.eventCode,
    raw.subReasonCode,
  );
  const time = parseDate(raw.eventTime);
  const clockText = time ? '' : cleanScalar(raw.eventTime, 100);
  const code = providerCode(raw.eventCode);
  if (!time && !code && classified.status === 'unknown') return null;
  const eventLocation = location(raw.location);
  const key = eventKey(raw);
  return {
    classified,
    reason: REASONS.get(statusKey(raw.subReasonCode)),
    timestamp: time?.timestamp ?? Number.NEGATIVE_INFINITY,
    departure: classified.stage === 'in_transit' && key.includes('departed'),
    event: {
      ...(time ? { time: time.iso } : clockText ? { provider_time_text: clockText } : {}),
      ...(eventLocation ? { location: eventLocation } : {}),
      description: eventDescription(key, classified, raw.subReasonCode),
      stage: classified.stage,
      ...(code ? { provider_code: code } : {}),
    },
  };
}

/** How close Amazon lists the same scan again: the same code, place and wording within two minutes. */
const REPEAT_SCAN_MS = 120_000;

/**
 * Amazon lists a scan again seconds later, at the same place with the same code and wording: a station's
 * arrival and the return it starts three times in 90 seconds, a departure twice in 3. The first one stands
 * for them. `events` is newest first; the result keeps that order.
 */
function foldRepeatedScans(events: ParsedEvent[]): ParsedEvent[] {
  const kept = new Map<string, number>();
  const result: ParsedEvent[] = [];
  for (const item of [...events].reverse()) {
    const key = JSON.stringify([item.event.provider_code ?? '', item.event.location ?? '', item.event.description ?? '']);
    const first = kept.get(key);
    if (first !== undefined && item.timestamp - first >= 0 && item.timestamp - first <= REPEAT_SCAN_MS) continue;
    kept.set(key, item.timestamp);
    result.push(item);
  }
  return result.reverse();
}

/**
 * Once a scan has sent the parcel back, the scans after it carry it to its sender, "Undeliverable" being
 * the reason it goes back and the delivery the sender's own. A round or a delivery before the parcel has
 * left the place that sent it back is the recipient's after all. `events` is newest first; returns whether
 * the parcel goes back.
 */
function restageReturn(events: ParsedEvent[]): boolean {
  const leg = announcedReturn(events.map(({ event }) => event), { starts: (event) => startsReturn(event.provider_code) });
  if (!leg) return false;
  for (const item of events.slice(0, leg.start + 1)) {
    if (item.classified.status === 'unknown') continue;
    const { classified } = item;
    const { stage, return_state } = onReturnLeg(classified.stage);
    if (stage === 'returned') {
      item.classified = RETURNED;
      Object.assign(item.event, { stage, description: RETURNED.description });
    } else if (return_state || classified === UNDELIVERABLE || classified === RETURNING) {
      // A loss or a refusal on the way back stays what it is.
      if (stage === 'exception') item.classified = RETURNING;
      Object.assign(item.event, { stage, return_state: 'under_way' });
    }
  }
  return true;
}

/** How soon after the out-for-delivery scan a departure from its station is the van leaving. */
const VAN_DEPARTURE_MS = 3_600_000;

/** Milliseconds from one scan to the next, or NaN. */
function scanGapMs(from: CarrierEvent, to: CarrierEvent): number {
  return from.time && to.time ? Date.parse(to.time) - Date.parse(from.time) : Number.NaN;
}

/**
 * A departure scanned right after the out-for-delivery scan, within the hour
 * and at the same station, is the van leaving with the parcel: still out for
 * delivery. Read as a facility departure it would step the newest scan back to
 * in transit. `events` is newest first.
 */
function restageVanDepartures(events: ParsedEvent[]): void {
  for (let index = events.length - 2; index >= 0; index--) {
    const item = events[index]!;
    const previous = events[index + 1]!;
    const gap = scanGapMs(previous.event, item.event);
    if (item.departure && previous.classified.stage === 'out_for_delivery' && previous.classified !== VAN_DEPARTURE
      && item.event.location && item.event.location === previous.event.location && gap >= 0 && gap <= VAN_DEPARTURE_MS) {
      item.classified = VAN_DEPARTURE;
      item.event.stage = VAN_DEPARTURE.stage;
    }
  }
}

/**
 * A customer's update and a return label move nothing: their row keeps the stage of the scan before it, or
 * the label's when it comes first, as a customer's update before the pickup does. `events` is newest first.
 */
function restageUnmovingRows(events: ParsedEvent[]): void {
  let stage = CUSTOMER_UPDATE.stage;
  for (let index = events.length - 1; index >= 0; index--) {
    const item = events[index]!;
    if (item.classified !== CUSTOMER_UPDATE && item.classified !== RETURN_LABEL) {
      stage = item.classified.stage;
      continue;
    }
    item.classified = { ...item.classified, stage };
    Object.assign(item.event, { stage, stage_source: 'none' });
  }
}

/**
 * A parcel its seller brings to a sorting center has no pickup scan: the center's receipt
 * (`Received`) right after the label is the acceptance. Returns that scan when it is the one.
 */
function readSortingCenterIntake(events: ParsedEvent[]): ParsedEvent | undefined {
  const oldestFirst = [...events].reverse();
  const moved = oldestFirst.findIndex((item) => item.classified.stage && item.classified.stage !== 'registered');
  const first = moved > 0 && oldestFirst.slice(0, moved).some((item) => item.classified.stage === 'registered') ? oldestFirst[moved] : undefined;
  if (first?.event.provider_code !== 'Received' || first.classified.stage !== 'in_transit') return undefined;
  first.classified = { ...first.classified, stage: 'accepted' };
  first.event.stage = 'accepted';
  return first;
}

function metadataValue(metadata: JsonObject, field: string): unknown {
  const value = metadata[field];
  if (!isRecord(value)) return value;
  return value.stringValue ?? value.date ?? value.value;
}

export function normalizeAmazonShippingTrackingNumber(raw: string): string {
  const value = raw.trim().toLocaleUpperCase('en-US').replace(/[\s.-]/g, '');
  if (!isAmazonTrackingNumber(value)) {
    throw new InvalidInputError(PROVIDER, 'Amazon tracking numbers need a European country prefix and 10 digits, TBA, TBC or TBM and 12 digits, or TBAU or TBR and 9 digits');
  }
  return value;
}

export function amazonShippingTrackingUrl(rawTrackingNumber: string): string {
  const trackingNumber = normalizeAmazonShippingTrackingNumber(rawTrackingNumber);
  return amazonShippingUrl(trackingNumber);
}

export function amazonShippingTrackingApiUrl(rawTrackingNumber: string): string {
  const trackingNumber = normalizeAmazonShippingTrackingNumber(rawTrackingNumber);
  return `${amazonShippingOrigin(trackingNumber)}/api/tracker/${encodeURIComponent(trackingNumber)}`;
}

export function parseAmazonShippingTrackingResponse(
  payload: unknown, zone: string | null = 'Europe/Paris', trackingNumber?: string, provider = PROVIDER,
): CarrierResult {
  if (!isRecord(payload)) {
    throw new SchemaError(provider, `${provider} returned an invalid tracking response`);
  }
  const progress = parseSerializedRecord(payload.progressTracker, 'progress tracker', provider);
  const errors = Array.isArray(progress.errors) ? progress.errors : [];
  if (errors.some(isNotFoundError)) throw new AmazonShippingNotFoundError(provider);

  // The endpoint is shipment-scoped but does not normally echo identity. Reject a
  // contradictory ID when supplied; never accept a generic page or status alone.
  const identitySummary = isRecord(progress.summary) ? progress.summary : {};
  const identityMetadata = isRecord(identitySummary.metadata) ? identitySummary.metadata : {};
  for (const identity of [payload.trackingId, payload.trackingID, progress.trackingId, metadataValue(identityMetadata, 'trackingId')]) {
    if (trackingNumber && identity != null && (typeof identity !== 'string' || identity.toUpperCase() !== trackingNumber)) {
      throw new SchemaError(provider, `${provider} returned a different tracking number`);
    }
  }
  if (!['SWA', 'MCF'].includes(String(progress.trackerSource))) throw new AmazonShippingNotFoundError(provider);
  if (errors.length && errors.every((error) => isRecord(error) && error.errorCode === 'SHIPMENT_OLDER_THAN_SUPPORTED_AGE')) {
    throw new AmazonShippingHistoryExpiredError(provider);
  }
  if (errors.length) throw new SchemaError(provider, `${provider} returned tracking errors`);
  const history = optionalSerializedRecord(payload.eventHistory, 'event history', provider);
  const seen = new Set<string>();
  const parsedEvents: ParsedEvent[] = [];
  eventRecords(history).slice(0, MAX_EVENTS_TO_INSPECT).forEach((raw) => {
    const parsed = parseEvent(raw);
    if (!parsed) return;
    const identity = JSON.stringify([
      parsed.event.time ?? parsed.event.provider_time_text ?? '',
      parsed.event.location ?? '',
      parsed.event.provider_code ?? '',
      parsed.event.description ?? '',
    ]);
    if (seen.has(identity)) return;
    seen.add(identity);
    parsedEvents.push(parsed);
  });
  if (listsNewestFirst(parsedEvents.map(({ event }) => event)) === false) parsedEvents.reverse();
  parsedEvents.sort((left, right) => right.timestamp - left.timestamp);
  const scans = foldRepeatedScans(parsedEvents);
  restageVanDepartures(scans);
  const goesBack = restageReturn(scans);
  restageUnmovingRows(scans);
  const intake = readSortingCenterIntake(scans);
  const events = scans.slice(0, MAX_EVENTS_TO_RETURN).map(({ event }) => event);

  const summary = isRecord(progress.summary) ? progress.summary : {};
  const metadata = isRecord(summary.metadata) ? summary.metadata : {};
  const tags = Array.isArray(summary.containerStatusTags)
    ? summary.containerStatusTags.join(' ')
    : '';
  const trackingStatus = metadataValue(metadata, 'trackingStatus');
  const current = classifyStatus(trackingStatus, summary.status, tags);
  const latestKnown = scans.find((item) => item.classified.status !== 'unknown');
  // A summary whose only signal repeats the newest scan's event code says less
  // than that scan, which is also read by its string id and the scan before it.
  const newestCode = scans[0]?.event.provider_code;
  const echoesNewest = !statusKey(trackingStatus) && !tags && newestCode !== undefined
    && statusKey(summary.status) === statusKey(newestCode);
  // A summary saying delivered when no scan does is not taken: the tracker said so of parcels
  // that had just left their pickup site and went on being scanned for another day.
  const unscannedDelivery = current.stage === 'delivered' && latestKnown !== undefined
    && !scans.some((item) => item.classified.stage === 'delivered');
  // A delay moves nothing: a parcel whose scans show only its label keeps that stage, with the delay as its text.
  const unmovedDelay = current === DELAYED && latestKnown?.classified.stage === 'registered';
  // Nor does a summary in transit over that intake, the newest scan.
  const intakeNewest = intake !== undefined && intake === latestKnown && current.stage === 'in_transit';
  // A summary saying undeliverable after a scan that sent the parcel back names why it goes back, and one
  // saying in transit or delivered tells of the way back.
  const returning = goesBack && (current === UNDELIVERABLE || returnLegStage(current.stage) !== current.stage);
  const active = unmovedDelay ? { ...latestKnown.classified, description: DELAYED.description }
    : returning ? (latestKnown?.classified === RETURNED ? RETURNED : RETURNING)
      : current.status !== 'unknown' && !echoesNewest && !unscannedDelivery && !intakeNewest ? current : latestKnown?.classified;
  if (!active) {
    throw new SchemaError(provider, `${provider} returned incomplete tracking details`);
  }

  const fallbackUpdate = [
    'deliveryDate',
    'pickupEventDate',
    'creationDate',
  ].map((field) => parseDate(metadataValue(metadata, field))).find(Boolean) ?? null;
  const expected = parseDate(
    progress.expectedDeliveryDate
      ?? metadataValue(metadata, 'expectedDeliveryDate')
      ?? metadataValue(metadata, 'promisedDeliveryDate'),
  );
  const delivered = active.stage === 'delivered';
  // No delivery is due once it is made, once Amazon has given it up or while the parcel goes back: the tracker's
  // summary then names no day, whatever the reply's promise still says.
  const due = !delivered && active !== RETURNED && active !== RETURNING && active !== UNDELIVERABLE;
  const delivery = delivered
    ? scans.find((item) => item.classified.status === 'delivered' && item.event.time)?.event.time
    : undefined;
  // The delivery scan's text names where the parcel was left.
  const deliveryText = delivered
    ? scans.find((item) => item.classified.status === 'delivered')?.event.description
    : undefined;
  // Why the parcel failed at the door or was given up: by the newest scan of a failure when it is that one, else by the
  // summary. A customer's update and the scans of the way back give no reason, and an attempt there is one at the sender's door.
  // A parcel that went out again after it, or moved on and then met another problem, as a loss, has not that reason.
  const attempted = ({ event }: ParsedEvent) => statusKey(event.provider_code) === 'deliveryattempted';
  const turned = goesBack ? scans.map(({ event }) => startsReturn(event.provider_code)).lastIndexOf(true) : -1;
  const at = scans.findIndex((item, index) => (item.event.stage === 'failed_attempt' || item.event.stage === 'exception') && item.event.stage_source !== 'none'
    && !(index < turned && attempted(item)) && (item.classified !== RETURNING || item.reason));
  const failure = scans[at];
  const wentOut = scans.slice(turned + 1, Math.max(at, 0)).some(({ event }) => event.stage === 'out_for_delivery');
  const movedOn = active.stage === 'exception' && active !== RETURNING && active !== UNDELIVERABLE
    && scans.slice(0, Math.max(at, 0)).some(({ classified, event }) => classified === RETURNING || event.stage === 'in_transit');
  const its = failure && !wentOut && !movedOn
    && (failure.event.stage === active.stage || (active.stage === 'failed_attempt' && attempted(failure)));
  const reason = (its ? failure.reason : undefined) ?? REASONS.get(statusKey(metadataValue(metadata, 'reasonCode')));
  return {
    status: active.status,
    current_stage: active.stage,
    ...(active === RETURNING ? { return_state: 'under_way' as const } : {}),
    last_status_text: deliveryText ?? active.description,
    ...waitingReason(active.stage, reason),
    last_update: events[0]?.time ?? fallbackUpdate?.iso ?? null,
    expected_delivery: !due || !expected ? null : promiseDay(expected.timestamp, zone, trackingNumber),
    ...(delivery ? { delivered_at: delivery } : {}),
    ...(zone ? { timezone: zone } : {}),
    ...shop(payload, metadata),
    ...recipient(payload.addresses, provider),
    ...(delivered ? handover(payload) : {}),
    events,
  };
}

// A North American or Australian number names its country, not the recipient's zone. Its promise's day is the one
// every zone of that country reads at that instant: Amazon promises US deliveries for 11 PM Eastern, the same
// evening from Hawaii to New York. A promise that falls on two dates across the country has no day.
const COUNTRY_ZONES: readonly (readonly [prefix: string, zones: readonly string[]])[] = [
  ['TBAU', ['Australia/Perth', 'Australia/Darwin', 'Australia/Adelaide', 'Australia/Brisbane', 'Australia/Sydney', 'Australia/Hobart']],
  ['TBA', ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles',
    'America/Anchorage', 'America/Adak', 'Pacific/Honolulu']],
  ['TBC', ['America/St_Johns', 'America/Halifax', 'America/Toronto', 'America/Winnipeg', 'America/Regina',
    'America/Edmonton', 'America/Vancouver']],
  ['TBM', ['America/Cancun', 'America/Mexico_City', 'America/Mazatlan', 'America/Tijuana']],
];

function promiseDay(timestamp: number, zone: string | null, trackingNumber: string | undefined): string | null {
  if (zone) return DateTime.fromMillis(timestamp, { zone }).toISODate();
  const number = trackingNumber?.toLocaleUpperCase('en-US');
  const zones = number ? COUNTRY_ZONES.find(([prefix]) => number.startsWith(prefix))?.[1] : undefined;
  const days = new Set(zones?.map((name) => DateTime.fromMillis(timestamp, { zone: name }).toISODate()));
  return days.size === 1 ? [...days][0] ?? null : null;
}

export function amazonShippingTimezone(number: string): string | null {
  if (number.startsWith('TB')) return null; // A North American or Australian number cannot establish a local timezone.
  const zones: Record<string, string> = {
    UK: 'Europe/London', GB: 'Europe/London', IE: 'Europe/Dublin', PT: 'Europe/Lisbon',
    FI: 'Europe/Helsinki', EE: 'Europe/Tallinn', LV: 'Europe/Riga', LT: 'Europe/Vilnius',
    GR: 'Europe/Athens', CY: 'Asia/Nicosia', RO: 'Europe/Bucharest', BG: 'Europe/Sofia',
    IS: 'Atlantic/Reykjavik', TR: 'Europe/Istanbul',
  };
  return zones[number.slice(0, 2)] ?? 'Europe/Paris';
}

/** One of Amazon's tracker sites, with the numbers it holds and the name its carrier has. */
export interface AmazonTrackerSite {
  provider: string;
  normalize(raw: string): string;
  origin(trackingNumber: string): string;
  /** The zone whose day an expected delivery is given on, or null when the number does not settle it. */
  timezone(trackingNumber: string): string | null;
}

const SHIPPING_SITE: AmazonTrackerSite = {
  provider: PROVIDER, normalize: normalizeAmazonShippingTrackingNumber, origin: amazonShippingOrigin, timezone: amazonShippingTimezone,
};

export class AmazonShippingTracker {
  readonly timeoutMs: number;
  readonly #fetcher: typeof fetch | undefined;
  readonly #userAgent: string;

  constructor(options: number | AmazonShippingOptions = {}, private readonly site: AmazonTrackerSite = SHIPPING_SITE) {
    const { timeoutMs = DEFAULT_TIMEOUT_MS, fetcher, userAgent } = typeof options === 'number'
      ? { timeoutMs: options, fetcher: undefined, userAgent: undefined }
      : options;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new TypeError(`${site.provider} timeout must be positive`);
    }
    this.timeoutMs = timeoutMs;
    this.#fetcher = fetcher;
    this.#userAgent = userAgentOf(userAgent);
  }

  async fetch(rawTrackingNumber: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const { provider } = this.site;
    const trackingNumber = this.site.normalize(rawTrackingNumber);
    const origin = this.site.origin(trackingNumber);
    const budget = lookupBudget(context, this.timeoutMs);
    const { bytes } = await fetchBounded(`${origin}/api/tracker/${encodeURIComponent(trackingNumber)}`, {
      signal: budget.signal,
      headers: {
        Accept: 'application/json',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: `${origin}/tracking/${encodeURIComponent(trackingNumber)}`,
        'User-Agent': this.#userAgent,
      },
    }, {
      provider: `${provider} tracking`,
      timeoutMs: Math.min(this.timeoutMs, budget.remainingMs()),
      maxBytes: MAX_RESPONSE_BYTES,
      ...(this.#fetcher ? { fetcher: this.#fetcher } : {}),
    });
    const head = decodeText(bytes.subarray(0, 64_000));
    if (/^\s*</.test(head)) {
      if (CAPTCHA.test(head)) throw new ChallengeError(provider, `${provider} asked for a captcha`);
      throw new IndeterminateError(provider, `${provider} answered with its tracking page instead of tracking data`);
    }
    let payload: unknown;
    try {
      payload = parseJsonBytes(bytes, provider);
    } catch (cause) {
      throw new SchemaError(provider, `${provider} returned invalid tracking JSON`, { cause });
    }
    return parseAmazonShippingTrackingResponse(payload, this.site.timezone(trackingNumber), trackingNumber, provider);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new AmazonShippingTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return {
    id: 'amazon-shipping',
    steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
