import type { ClassifiedStatus } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

const STATUS = new Map<string, ClassifiedStatus>([
  ['Pickup Awaited', { status: 'pending', stage: 'registered' }],
  ['Pickup Scheduled', { status: 'pending', stage: 'registered' }],
  ['Booked', { status: 'pending', stage: 'registered' }],
  ['Booked at Origin Branch', { status: 'pending', stage: 'registered' }],
  ['Picked Up', { status: 'in_transit', stage: 'accepted' }],
  ['Pickup Completed', { status: 'in_transit', stage: 'accepted' }],
  ['In Transit', { status: 'in_transit', stage: 'in_transit' }],
  ['Out For Delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Delivered', { status: 'delivered', stage: 'delivered' }],
  ['RTO Booked', { status: 'exception', stage: 'exception' }],
  // The tracking page's labels.
  ['Pickup requested', { status: 'pending', stage: 'registered' }],
  ['Pickup rescheduled', { status: 'pending', stage: 'registered' }],
  ['Not picked', { status: 'pending', stage: 'registered' }],
  ['On The Way', { status: 'in_transit', stage: 'in_transit' }],
  ['At Processing Centre', { status: 'in_transit', stage: 'in_transit' }],
  ['At Destination', { status: 'in_transit', stage: 'in_transit' }],
  ['Undelivered', { status: 'exception', stage: 'failed_attempt' }],
  ['Reattempt Initiated', { status: 'in_transit', stage: 'in_transit' }],
  // A remark that the parcel is put on a round, before the delivery centre receives it; the round is Out For Delivery.
  ['Scheduled for delivery', { status: 'in_transit', stage: 'in_transit' }],
  ['Return Approval awaited', { status: 'exception', stage: 'exception' }],
  ['Return Initiated', { status: 'exception', stage: 'exception' }],
  ['Return - Initiated', { status: 'exception', stage: 'exception' }],
  // The collection from the sender put off: DTDC does not have the parcel yet.
  ['Pick Up is Re-Scheduled', { status: 'pending', stage: 'registered' }],
]);

const STATUS_BY_WORDING = new Map([...STATUS].map(([label, status]) => [normalizeStatusWording(label), status]));
// The page names the hub a parcel reaches or leaves: "Arrived at DELHI", "Dispatched from MATHURA". Its remarks, lines
// without a label, name a centre receiving the parcel on its way, "Received at DELHI Processing Centre" or "… Delivery
// Centre", and the way between two hubs.
const HUB_MOVEMENT = /^(?:arrived at|dispatched from) \S|^received at (?!origin\b)\S.* (?:processing|delivery) cent(?:re|er)$|^on its way (?:between \S.* and|within) \S/;

// DTDC has the parcel at its first centre, under the label "Booked" when no collection was scanned before.
const AT_ORIGIN = /^received at origin processing cent(?:re|er)$/;

/** A status label of the feed or the tracking page, in any case, or the line of a scan that has none. */
function statusOf(wording: string): ClassifiedStatus | undefined {
  const normal = normalizeStatusWording(wording);
  if (AT_ORIGIN.test(normal)) return { status: 'in_transit', stage: 'accepted' };
  return STATUS_BY_WORDING.get(normal) ?? (HUB_MOVEMENT.test(normal) ? { status: 'in_transit', stage: 'in_transit' } : undefined);
}

// A remark of a failed delivery without its reason. DTDC writes it before the round, even at the parcel's first centre: a
// round that failed has the label "Undelivered" and a line with the reason.
const NO_REASON = /^undelivered(?: due to)?$/;

/** A scan's status: its label's, but for a booking whose line says the origin centre received the parcel, else its line's. */
export function dtdcStatus(label: string, line = ''): ClassifiedStatus | undefined {
  if (!label && NO_REASON.test(normalizeStatusWording(line))) return { status: 'in_transit', stage: 'in_transit' };
  const own = label ? statusOf(label) : undefined;
  return own && !(own.stage === 'registered' && AT_ORIGIN.test(normalizeStatusWording(line))) ? own : statusOf(line);
}

const DELIVERED = normalizeStatusWording('Delivered');

/**
 * What the map says about one scan: its wording, when that is one of the status labels the
 * parser reads, or a line it reads without a label: a hub's arrival or departure, a centre's
 * receipt and the way between two hubs. The scan's own label, which the parser reads first, is
 * not stored; a scan worded with a label carries the same step in it. A delivery is a return on
 * the return leg, which the map is not asked by.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => (wording === DELIVERED ? undefined : statusOf(wording)?.stage),
  gaps: [{ wording: DELIVERED, note: "Delivered on the forward leg, or returned to the sender on the return leg: the map is not asked by the scan's leg." }],
};
