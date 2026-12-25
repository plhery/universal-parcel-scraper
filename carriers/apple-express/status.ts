import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Apple Express's status wordings, from its tracking API and its older SprintStar and
 * goapple pages. The reply gives a scan no code; another wording falls to the shared
 * wording rules.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(([
  // The shipper sent the order; the parcel has not reached Apple Express.
  ['Waiting for Parcel', 'registered'],
  ['Electronic Order Request Received from Shipper', 'registered'],
  ['Order Created', 'registered'],
  // The first scan at the origin depot, before the line haul to another province.
  ['Package Processed', 'accepted'],
  ['In Transit', 'in_transit'],
  ['En Route to Destination Sort Facility', 'in_transit'],
  ['Package Arrived', 'in_transit'],
  ['Package Scanned', 'in_transit'],
  // At the delivering depot, before the round; the words "out for delivery" are a promise.
  ['Parcel Received, Out for Delivery Soon', 'in_transit'],
  ['In Transit to Local Sort Facility', 'in_transit'],
  ['Arrived at Local Sort Facility', 'in_transit'],
  ['Processed for Delivery', 'in_transit'],
  ['In Transit to Canada Sort Facility', 'in_transit'],
  ['Arrived at Canada Sort Facility', 'in_transit'],
  ['Out for Delivery', 'out_for_delivery'],
  ['Out for Delivery, second attempt', 'out_for_delivery'],
  ['Delivered', 'delivered'],
  ['Delivered - Left at door', 'delivered'],
  // The driver could not get into the building; the parcel goes out again.
  ['Exception - No Buzz Code', 'failed_attempt'],
  // The business was closed, or nobody was home: another attempt follows on the next delivery day.
  ['Exception - Business Closed', 'failed_attempt'],
  ['Exception - No Answer', 'failed_attempt'],
  // The way back starts.
  ['Return to Shipper', 'exception'],
  ['Parcel Processed for Return', 'exception'],
  // The shipper has the parcel back, after the sentence in brackets about the delivery that failed.
  ['Returned', 'returned'],
] as const).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));

/**
 * Records of a message or a request, logged beside the scan they follow. They move
 * nothing, so they keep that scan's stage without being evidence of it.
 */
const NOTICES = [
  'Pending Delivery Notification Sent',
  'Delivery Notification Sent',
  'Delivery Exception Notification Sent',
  'Pickup notification email sent',
  'Delivery notification email sent',
  'Delivery Instructions Added',
] as const;
const NOTICE_KEYS: ReadonlySet<string> = new Set(NOTICES.map(normalizeStatusWording));

/** The state number of an order its shipper gets back, on the way there and once it has arrived. */
export const RETURN_TO_ORIGIN = 14;

/**
 * The order's own state, by the names the page's script gives them, where the state
 * alone says more than the wording beside it: the page shows a cancelled order's
 * cancellation instead of its history.
 */
const SUMMARY_STATES: ReadonlyMap<number, Stage> = new Map([
  [7, 'exception'], // Cancelled
  [RETURN_TO_ORIGIN, 'exception'], // ReturntoOrigin
  [29, 'exception'], // PackageLost
]);

/** The key of a status wording, without the note that follows it in brackets. */
const keyOf = (wording: string): string => normalizeStatusWording(wording).replace(/ \(.*\)$/, '');

/** The stage the map gives a status wording. */
export function appleExpressMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(keyOf(wording));
}

/** Whether a row records a message or a request rather than a scan. */
export function isAppleExpressNotice(wording: string): boolean {
  return NOTICE_KEYS.has(keyOf(wording));
}

/** The stage the order's state number gives on its own. */
export function appleExpressStateStage(state: number): Stage | undefined {
  return SUMMARY_STATES.get(state);
}

const RETURNS: ReadonlySet<string> = new Set(['Return to Shipper', 'Parcel Processed for Return'].map(normalizeStatusWording));

/** Whether the order's state number or its current status sends the parcel back to its shipper. */
export function isAppleExpressReturn(state: number | null, current: string): boolean {
  return state === RETURN_TO_ORIGIN || RETURNS.has(keyOf(current));
}

/** A status wording's stage: the map's, else the shared wording rules', else nothing. Notices have none. */
export function appleExpressStage(wording: string): ClassifiedWording | null {
  const mapped = appleExpressMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (isAppleExpressNotice(wording)) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => appleExpressMappedStage(wording),
  gaps: NOTICES.map((wording) => ({
    wording: normalizeStatusWording(wording),
    note: 'A record of a message or a request, logged beside the scan it follows; it moves nothing.',
  })),
};
