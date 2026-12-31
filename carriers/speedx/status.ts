import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const REGISTERED: ClassifiedStatus = { status: 'pending', stage: 'registered' };
const ACCEPTED: ClassifiedStatus = { status: 'in_transit', stage: 'accepted' };
const IN_TRANSIT: ClassifiedStatus = { status: 'in_transit', stage: 'in_transit' };
const OUT_FOR_DELIVERY: ClassifiedStatus = { status: 'out_for_delivery', stage: 'out_for_delivery' };
const READY_FOR_PICKUP: ClassifiedStatus = { status: 'out_for_delivery', stage: 'ready_for_pickup' };
const FAILED_ATTEMPT: ClassifiedStatus = { status: 'exception', stage: 'failed_attempt' };
const DELIVERED: ClassifiedStatus = { status: 'delivered', stage: 'delivered' };
const EXCEPTION: ClassifiedStatus = { status: 'exception', stage: 'exception' };
const RETURNED: ClassifiedStatus = { status: 'exception', stage: 'returned' };

// Event codes seen on the tracking page. A label is only data from the
// shipper, not a parcel SpeedX holds, and nor is the pickup it books.
const CODES = new Map<string, ClassifiedStatus>([
  ['50001', REGISTERED],
  ['51001', REGISTERED],
  // A pickup that failed at the shipper's, absent or closed when the driver came, out of the van's reach or with a
  // parcel count that did not match the booking: SpeedX still does not hold the parcel, and a later pickup collects it.
  ['51101', REGISTERED],
  ['51102', REGISTERED],
  ['51105', REGISTERED],
  ['51107', REGISTERED],
  // The driver collected the booked pickup from the shipper.
  ['51005', ACCEPTED],
  // The parcel on its way from the shipper to SpeedX's origin facility, between the label and the arrival there.
  ['50002', IN_TRANSIT],
  // After the pickup, the arrival at SpeedX's origin facility, minutes before its processing there.
  ['52001', IN_TRANSIT],
  ['52002', IN_TRANSIT],
  ['57112', IN_TRANSIT],
  ['57101', IN_TRANSIT],
  ['57102', IN_TRANSIT],
  ['57113', IN_TRANSIT],
  ['57104', OUT_FOR_DELIVERY],
  ['57607', FAILED_ATTEMPT],
  ['57614', FAILED_ATTEMPT],
  // The day's note on a parcel not delivered that day; it goes out again the next morning.
  ['57409', IN_TRANSIT],
  // After a round out for delivery, held at the service center for a review: filed under LAST_MILE_ATTEMPTED, but the
  // words name no visit.
  ['57649', EXCEPTION],
  ['57201', DELIVERED],
  // After the round out for delivery, at a parcelshop: the parcel left there (Delivered to PUDO,
  // filed under LAST_MILE_DELIVERED) waits for the recipient, then the recipient collects it.
  ['57204', READY_FOR_PICKUP],
  ['57701', READY_FOR_PICKUP],
  ['57702', DELIVERED],
  // The parcel's hold at the parcelshop ran out uncollected; the return to the shipper follows minutes later.
  ['57703', EXCEPTION],
  // The delivery address corrected, filed under LAST_MILE_INTERCEPT: seen before the parcel landed,
  // and its transit went on. A fix, not a hold.
  ['57401', IN_TRANSIT],
  // A delivery instruction added or the address updated, after the arrival at the destination facility: the
  // recipient's note for the round, filed like the correction above. Not a hold.
  ['57114', IN_TRANSIT],
  // The parcel relabelled at the facility after an address correction: it is processed again and goes back out.
  ['57406', IN_TRANSIT],
  // SpeedX's own note once a parcel has had no scan for five days, repeated every five: it holds nothing up.
  ['57412', IN_TRANSIT],
  ['57413', EXCEPTION],
  ['57504', EXCEPTION],
  ['59116', EXCEPTION],
]);

// The category each event carries, for codes not seen yet. Pickup holds the
// label scan, so it and any other category are left to the wording rules.
const CATEGORIES = new Map<string, ClassifiedStatus>([
  ['ORIGIN_HANDLING', IN_TRANSIT],
  ['LAST_MILE_ENROUTE', IN_TRANSIT],
  ['LAST_MILE_DELIVERED', DELIVERED],
  ['LAST_MILE_ATTEMPTED', FAILED_ATTEMPT],
  ['LAST_MILE_UNDELIVERED', EXCEPTION],
  ['LAST_MILE_INTERCEPT', EXCEPTION],
  ['LAST_MILE_RETURNS', RETURNED],
]);

/** An event's stage from its code, else from its category; undefined for the wording rules to decide. */
export function speedxStatus(code: string, category = ''): ClassifiedStatus | undefined {
  return CODES.get(code) ?? CATEGORIES.get(category);
}

// A delivery names where the parcel was left after its full stop: "Delivered. Position: Front Door". The drop at a
// parcelshop names a place at the shop the same way: "Delivered to PUDO. Position: Lobby".
const POSITION = /^delivered( to pudo)?\. position: \S[^.]{0,59}$/;
const WORDINGS: ReadonlyMap<string, Stage> = new Map((statuses.entries as readonly { wording?: string; stage?: string }[])
  .filter((entry) => entry.wording && entry.stage).map((entry) => [normalizeStatusWording(entry.wording!), entry.stage as Stage]));

/**
 * The stage SpeedX's wording gives a scan a forwarder relays without SpeedX's event code, whatever
 * place a delivery or a drop at a parcelshop names; undefined for wording SpeedX's tracker has not shown.
 */
export function speedxRelayedStage(wording: string): Stage | undefined {
  const normalized = normalizeStatusWording(wording);
  const placed = POSITION.exec(normalized);
  if (placed) return placed[1] ? 'ready_for_pickup' : 'delivered';
  return WORDINGS.get(normalized);
}

/**
 * What the map says about one scan, by its event code. A code the map does not
 * list takes its stage from the event's category, which the code alone does
 * not carry, so it is not answered.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code)?.stage : undefined),
  gaps: [],
};
