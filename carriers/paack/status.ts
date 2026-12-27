/**
 * Paack event identifiers → product stage.
 *
 * The recipient page ships a timeline whose entries carry a stable `id` and a
 * translation `label`; the visible text is localized per viewer, so the map
 * keys on the identifiers instead. Both fields are reduced to lower-case
 * letters and digits and concatenated, then matched by substring, which keeps
 * suffixed variants ("scannedAtOriginHeader", "pudoAssignedHeader") on the
 * same stage as their base identifier.
 *
 * Order matters: return and failure identifiers are tested before the broader
 * delivery ones, so "notDelivered" can never match the "delivered" substring.
 * PaackGo Point identifiers come from the page's own vocabulary and are tested
 * before the generic words they contain: "rejectedByPudo" is a retried
 * delivery, not a rejection, and "collectedByCustomer" is the recipient
 * collecting the parcel, not a transit collection.
 * The page's history also lists steps it keeps off the timeline. A failed
 * delivery attempt can come there as `SA013` or `SA014` with no label, and a
 * round that ended without a delivery as `SI000`, labelled
 * `logisticIssueOpen`, so those codes are matched whole, and by the code alone
 * when a label the map does not know comes with it. `SI014`, `SA015` and the `SP` codes come with no label either, and
 * the page shows nothing for them: they are gaps.
 * Each mapped entry supplies the English description we display. A step whose
 * label says why it failed, or where a delivery was left, adds that in brackets,
 * in the words of Paack's own page (`REASONS`).
 *
 * Aggregators relay the English text of Paack's timeline instead of its
 * identifiers, or its French text for a French lookup. `paackScan` maps those
 * labels exactly, never by substring, and stores the same description as the
 * direct lookup so both copies of a scan read alike.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import type { Stage } from '../../generated/catalog.js';
import type { JsonObject } from '../../core/types.js';
import { statusMap as evriStatusMap } from '../evri/status.js';

export interface ClassifiedPaackStatus {
  status: CarrierStatus;
  stage: Stage;
  description: string;
}

/** Reduce a provider identifier or label to lower-case letters and digits. */
export function statusKey(value: unknown): string {
  return typeof value === 'string'
    ? value.toLocaleLowerCase('en-US').replace(/[^a-z0-9]+/g, '')
    : '';
}

function includesAny(value: string, candidates: string[]): boolean {
  return candidates.some((candidate) => value.includes(candidate));
}

const REGISTERED: ClassifiedPaackStatus = { status: 'pending', stage: 'registered', description: 'Shipment registered' };
/** The page's "The order was not received from" the shop, a step of each day the parcel does not reach Paack. */
const NOT_RECEIVED: ClassifiedPaackStatus = { ...REGISTERED, description: 'Not received from retailer' };
const ACCEPTED: ClassifiedPaackStatus = { status: 'in_transit', stage: 'accepted', description: 'Shipment accepted' };
const OUT_FOR_DELIVERY: ClassifiedPaackStatus = {
  status: 'out_for_delivery',
  stage: 'out_for_delivery',
  description: 'Out for delivery',
};
const DELIVERED: ClassifiedPaackStatus = { status: 'delivered', stage: 'delivered', description: 'Delivered' };
const DELIVERY_ISSUE: ClassifiedPaackStatus = { status: 'exception', stage: 'failed_attempt', description: 'Delivery issue' };
const ATTEMPT_FAILED: ClassifiedPaackStatus = { status: 'exception', stage: 'failed_attempt', description: 'Delivery attempt failed' };
const RETURNED: ClassifiedPaackStatus = { status: 'exception', stage: 'returned', description: 'Shipment returned' };
const RETURNING: ClassifiedPaackStatus = { status: 'exception', stage: 'exception', description: 'Returning to sender' };
/** The wording of a parcel on its way back from its PaackGo Point, before the reason. */
export const PAACK_RETURNING = RETURNING.description;
const EXCEPTION: ClassifiedPaackStatus = { status: 'exception', stage: 'exception', description: 'Shipment exception' };
const READY_FOR_PICKUP: ClassifiedPaackStatus = { status: 'out_for_delivery', stage: 'ready_for_pickup', description: 'Ready for pickup' };
const NEW_ATTEMPT: ClassifiedPaackStatus = { status: 'exception', stage: 'failed_attempt', description: 'New delivery attempt scheduled' };
/** The wording of the new attempt Paack schedules after a failed one. */
export const PAACK_NEW_ATTEMPT = NEW_ATTEMPT.description;
const COURIER_ASSIGNED: ClassifiedPaackStatus = { ...OUT_FOR_DELIVERY, description: 'Courier assigned' };
/** The wording of the courier Paack assigns to each delivery run. */
export const PAACK_COURIER_ASSIGNED = COURIER_ASSIGNED.description;
const IN_TRANSIT: ClassifiedPaackStatus = { status: 'in_transit', stage: 'in_transit', description: 'In transit' };
const RESCHEDULED: ClassifiedPaackStatus = { status: 'exception', stage: 'failed_attempt', description: 'Delivery rescheduled' };
/** The wording of a delivery day or slot moved. */
export const PAACK_RESCHEDULED = RESCHEDULED.description;
/**
 * The steps that move the delivery day, which Paack lists as its registration. `integrationError` is one: "Following
 * an error in receiving the data for your order, Paack has corrected your delivery slot." `appointmentChangedToNextAvailableDay`
 * comes with the first scan at origin: "Your order has arrived at Paack's distribution center, and the new delivery date is" the day.
 */
const RESCHEDULES = ['appointmentrescheduled', 'appointmentbroughtforward', 'appointmentscheduled', 'appointmentchanged', 'integrationerror'];
/**
 * Why a step failed or who has the parcel, by the label the page keys its words on: the page's short status ("Customer
 * absent"), or what its heading or text adds ("With a 3rd party"). `attemptedOther`, `logisticIssueOpen` and `delivered` give none.
 */
const REASONS = new Map<string, string>([
  ['absent', 'Customer absent'],
  ['incorrectaddress', 'Incorrect address'],
  ['codnotaccepted', 'Missing cash on delivery'],
  ['rejected', 'Rejected by customer'],
  ['cancelled', 'Cancelled'],
  ['logisticissueclosed', 'Logistic issue'],
  ['returnabsent', 'Customer absent, return in progress'],
  ['incorrectaddressreturn', 'Incorrect address, return in progress'],
  ['returncodnotaccepted', 'Missing cash on delivery, return in progress'],
  ['returnother', 'Return in progress'],
  ['pudoclosed', 'PaackGo Point closed'],
  ['pudofull', 'PaackGo Point full'],
  ['rejectedbypudo', 'Rejected by PaackGo Point'],
  ['inpudotoreturnexpired', 'Expired at PaackGo Point'],
  ['inpudotoreturnrejected', 'Rejected by customer'],
  ['inpudotoreturncodnotaccepted', 'Missing cash on delivery'],
  ['inpudotoreturndamaged', 'Logistic issue'],
  ['lostbypudo', 'Logistic issue'],
  ['delivered3rdparty', 'With a 3rd party'],
  ['deliveredsafeplace', 'In a safe place'],
  ['deliveredhousehold', 'To a household member'],
  ['collectedbycustomer', 'Collected from PaackGo Point'],
]);

function withReason(read: ClassifiedPaackStatus, reason: string | undefined): ClassifiedPaackStatus {
  return { ...read, ...(reason ? { description: `${read.description} (${reason})` } : {}) };
}

/** History codes that come without a label, matched whole. */
const CODES = new Map<string, ClassifiedPaackStatus>([
  // At the second of the new attempt Paack schedules after it, like the failure the timeline labels.
  ['sa013', ATTEMPT_FAILED],
  ['sa014', ATTEMPT_FAILED],
  // At the end of a delivery round that brought no outcome, before the parcel is back at the depot. The page
  // drops the delivery date and slot for it, as for a failed step.
  ['si000', DELIVERY_ISSUE],
]);

/** Paack's English timeline labels, keyed like `statusKey`, with the identifier each one renders. */
const RELAYED = new Map<string, ClassifiedPaackStatus>([
  ['orderdetailsreceived', REGISTERED], // manifested
  ['inpaacksdistributioncentre', ACCEPTED], // scannedAtOrigin
  ['outfordelivery', OUT_FOR_DELIVERY], // inDelivery
  ['delivered', DELIVERED], // delivered
  // A provider's words for two of Paack's steps: driverAssigned, at each round, and inProgress.
  ['driverassigned', COURIER_ASSIGNED],
  ['inprogress', IN_TRANSIT],
  // A provider's words for additionalDeliveryAttemptScheduled.
  ['wescheduledanewdeliveryattempt', NEW_ATTEMPT],
  // The failures, and the PaackGo Point's steps.
  ['customerabsent', withReason(DELIVERY_ISSUE, REASONS.get('absent'))],
  ['incorrectaddress', withReason(DELIVERY_ISSUE, REASONS.get('incorrectaddress'))],
  ['missingcashondelivery', withReason(DELIVERY_ISSUE, REASONS.get('codnotaccepted'))],
  ['rejectedbycustomer', withReason(EXCEPTION, REASONS.get('rejected'))],
  ['logisticissue', withReason(EXCEPTION, REASONS.get('logisticissueclosed'))],
  ['expiredatpaackgopoint', withReason(RETURNING, REASONS.get('inpudotoreturnexpired'))],
  ['faileddeliveryattempt', DELIVERY_ISSUE], // attemptedOther
  ['hasbeenrescheduled', DELIVERY_ISSUE], // logisticIssueOpen
  ['atpaackgopoint', READY_FOR_PICKUP], // droppedInPudo
  // The French labels a provider relays for a French lookup, accents dropped.
  ['detailsdelacommanderecus', REGISTERED], // manifested
  ['danslecentrededistributiondepaack', ACCEPTED], // scannedAtOrigin
  ['encoursdelivraison', OUT_FOR_DELIVERY], // inDelivery
  ['livre', DELIVERED], // delivered
  ['conducteurassigne', COURIER_ASSIGNED], // driverAssigned
  ['encours', IN_TRANSIT], // inProgress
  // Paack's label for logisticIssueOpen and for a PaackGo Point that was closed, full or refused the parcel.
  ['aetereprogramme', DELIVERY_ISSUE],
  ['clientnontrouve', withReason(DELIVERY_ISSUE, REASONS.get('absent'))],
  ['adresseincorrecte', withReason(DELIVERY_ISSUE, REASONS.get('incorrectaddress'))],
  ['refuseparleclient', withReason(EXCEPTION, REASONS.get('rejected'))],
  // A delivery day rescheduled or brought forward (appointmentRescheduled, appointmentBroughtForward), registrations
  // as Paack lists them: a relayed label has no place in Paack's history, whose steps give it its stage.
  ['livraisonreprogrammee', REGISTERED],
  ['votredatedelivraisonaeteavancee', REGISTERED],
]);

/** A relayed label keyed like `statusKey`, with its accents dropped first. */
function labelKey(label: string): string {
  return statusKey(label.normalize('NFD').replace(/\p{M}/gu, ''));
}

/**
 * The stage and stored wording of a Paack timeline label an aggregator relays.
 */
export function paackScan(label: string): { stage: Stage; wording: string } | undefined {
  const entry = RELAYED.get(labelKey(label));
  return entry && { stage: entry.stage, wording: entry.description };
}

/** The stage of a step, and its wording with the reason or the place its label gives. */
export function classifyPaackEvent(value: JsonObject): ClassifiedPaackStatus {
  return withReason(classify(value), REASONS.get(statusKey(value.label)));
}

function classify(value: JsonObject): ClassifiedPaackStatus {
  const key = `${statusKey(value.label)} ${statusKey(value.id)}`;
  const code = CODES.get(key.trim());
  if (code) return { ...code };
  if (includesAny(key, [
    'returnedsender',
    'returnedtosender',
    'returnedtoretailer',
  ])) {
    return { ...RETURNED };
  }
  // Expired, refused or unpaid at the PaackGo Point: on its way back to the retailer.
  if (includesAny(key, [
    'inpudotoreturnexpired',
    'inpudotoreturnrejected',
    'inpudotoreturncodnotaccepted',
  ])) {
    return { ...RETURNING };
  }
  // The point was closed, full or refused the parcel; Paack tries again.
  if (includesAny(key, ['pudoclosed', 'pudofull', 'rejectedbypudo'])) {
    return { ...DELIVERY_ISSUE };
  }
  if (includesAny(key, [
    'rejected',
    'damaged',
    'lost',
    'nondeliverable',
    'logisticissueclosed',
    'cancelled',
    'canceled',
  ])) return { ...EXCEPTION };
  if (includesAny(key, [
    'returntosenderscheduled',
    'returnabsent',
    'returnother',
    'absent',
    // "We tried to deliver your order", "there will be another attempt", as for an absence.
    'incorrectaddress',
    'notaccepted',
    'attempted',
    'deliveryfailed',
    'failedattempt',
    'notdelivered',
    'undelivered',
  ])) return { ...DELIVERY_ISSUE };
  if (includesAny(key, ['delivered', 'deliverycompleted', 'collectedbycustomer'])) return { ...DELIVERED };
  if (includesAny(key, ['droppedinpudo'])) return { ...READY_FOR_PICKUP };
  // The new attempt after a failed one: the stage stays on the failure until the courier sets out again.
  if (includesAny(key, ['additionaldeliveryattemptscheduled'])) return { ...NEW_ATTEMPT };
  if (includesAny(key, ['driverassigned'])) return { ...COURIER_ASSIGNED };
  if (includesAny(key, ['outfordelivery', 'indelivery'])) return { ...OUT_FOR_DELIVERY };
  if (includesAny(key, ['notreceivedfromretailer'])) return { ...NOT_RECEIVED };
  if (includesAny(key, [
    'manifested',
    'created',
    'orderreactivated',
    'appointmentbroughtforward',
    'appointmentrescheduled',
    'appointmentscheduled',
    'appointmentchanged',
    'integrationerror',
  ])) return { ...REGISTERED };
  if (includesAny(key, ['scannedatorigin'])) return { ...ACCEPTED };
  if (includesAny(key, [
    'received',
    'collected',
    'transit',
    'hub',
    'warehouse',
    'sorted',
    'pudoassigned',
    'inprogress',
  ])) {
    return { ...IN_TRANSIT };
  }
  // A history code the map knows, under a label it does not: SI000 as "logisticIssueOpen".
  const coded = CODES.get(statusKey(value.id));
  if (coded) return { ...coded };
  return { status: 'unknown', stage: 'in_transit', description: 'Shipment update' };
}

/**
 * A step of the history. Paack lists a delivery day moved (`appointmentRescheduled`, `appointmentBroughtForward`,
 * `appointmentScheduled`, `appointmentChangedToNextAvailableDay`, `integrationError`) as its registration; its page
 * says that the day or the timeslot has changed. After a delivery run the run brought no delivery and the day moved, so it is a failed attempt, as the
 * new attempt Paack schedules is. Before any run, and on a round that goes on, the adapter gives it the stage of the step before it.
 */
export function classifyPaackStep(value: JsonObject, read: ClassifiedPaackStatus): ClassifiedPaackStatus {
  return read.description === REGISTERED.description
    && includesAny(`${statusKey(value.label)} ${statusKey(value.id)}`, RESCHEDULES) ? { ...RESCHEDULED } : read;
}

/**
 * What a step says that was stored as "Shipment update" with its label after its code ("SP031-appointmentChangedToNextAvailableD",
 * cut at 40 characters) by a release that did not know the label. Undefined when the map still does not know it.
 */
export function storedStep(code: string): string | undefined {
  const [, id, label] = /^([A-Za-z]{2}\d{3})-(\w+)$/.exec(code) ?? [];
  if (!label) return undefined;
  const step = { id, label };
  const read = classifyPaackStep(step, classifyPaackEvent(step));
  return read.status === 'unknown' ? undefined : read.description;
}

/** The stage of each description the adapter writes, keyed as the app keys its observations. */
const DESCRIBED = new Map<string, Stage>([
  REGISTERED, NOT_RECEIVED, ACCEPTED, OUT_FOR_DELIVERY, DELIVERED, DELIVERY_ISSUE, ATTEMPT_FAILED, RETURNED, RETURNING,
  EXCEPTION, READY_FOR_PICKUP, NEW_ATTEMPT, COURIER_ASSIGNED, IN_TRANSIT, RESCHEDULED,
].map(({ description, stage }) => [normalizeStatusWording(description), stage]));

/** The stage of a description the adapter writes, with or without the reason after it. */
function describedStage(wording: string): Stage | undefined {
  return DESCRIBED.get(wording.replace(/ \([^()]*\)$/, ''));
}

/**
 * What the map says about one scan: the description the adapter writes for it, or a label of
 * Paack's an aggregator relays. A parcel Evri International hands over keeps Evri's scans, which
 * Evri's map reads.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => describedStage(wording) ?? paackScan(wording)?.stage
    // A history code stored beside "Shipment update" by a release that did not know it.
    ?? (wording === 'shipment update' ? CODES.get(statusKey(code))?.stage : undefined)
    ?? evriStatusMap.stage(code, wording),
  codeKey: statusKey,
  gaps: [{
    code: 'si014',
    note: 'A history step the page gives no label or status and keeps off its timeline, after a new attempt was put on a round. '
      + 'It states no movement, so it keeps the stage of the scan before it.',
  }, {
    code: 'sa015',
    note: 'A history step the page gives no label or status and keeps off its timeline, between a round and the new attempt set for it. '
      + 'It states no movement, so it keeps the stage of the scan before it.',
  }, {
    code: 'sp021',
    wording: 'shipment update',
    note: 'A courier assigned (driverAssigned) after the parcel was delivered, while the page stays on "Delivered". '
      + 'No run follows; it states no movement, so it keeps the stage of the scan before it.',
  }],
  // Paack's `SP` steps are those of a delivery on its way. Those that mean something to the recipient have a label, by which the
  // map reads them.
  gapNote: (code, wording) => {
    if (wording !== 'shipment update') return undefined;
    if (/^sp\d{3}$/.test(statusKey(code))) {
      return 'A history step the page gives no label or status and keeps off its timeline, such as the one beside the first scan at origin, '
        + 'between a courier assigned and the round, or beside the delivery. It states no movement, so it keeps the stage of the scan before it.';
    }
    return storedStep(code ?? '') === PAACK_RESCHEDULED
      ? 'A delivery day moved, stored by a release that did not know its label. Its place in the history gives it its stage, as the adapter reads it.'
      : undefined;
  },
};
