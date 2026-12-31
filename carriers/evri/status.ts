import type { ClassifiedStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// Exact English event labels from the official GlobalEco international portal.
// Evidence for observed versus synthetic boundaries lives in statuses.json.
const STATUSES: Record<string, ClassifiedStatus> = {
  'created': { status: 'pending', stage: 'registered' },
  'received at evri': { status: 'in_transit', stage: 'accepted' },
  'accepted': { status: 'in_transit', stage: 'accepted' },
  'consolidated': { status: 'in_transit', stage: 'in_transit' },
  'processed at export gateway': { status: 'in_transit', stage: 'in_transit' },
  'cross docked': { status: 'in_transit', stage: 'in_transit' },
  'in transit': { status: 'in_transit', stage: 'in_transit' },
  'in customs': { status: 'in_transit', stage: 'customs' },
  // The recipient's duty asked for before the parcel leaves ("Payment requested at LHR"), then paid ("Duty paid at LHR").
  'payment requested': { status: 'in_transit', stage: 'customs' },
  'payment reminder': { status: 'in_transit', stage: 'customs' },
  'payment receipt': { status: 'in_transit', stage: 'in_transit' },
  // The duty wasn't paid in time: the parcel is to go back to its sender.
  'pending return - expired': { status: 'exception', stage: 'exception' },
  'customs cleared': { status: 'in_transit', stage: 'in_transit' },
  'export customs clearance complete': { status: 'in_transit', stage: 'in_transit' },
  'departed origin country': { status: 'in_transit', stage: 'in_transit' },
  'arrived in country': { status: 'in_transit', stage: 'in_transit' },
  'handed to partner carrier': { status: 'in_transit', stage: 'in_transit' },
  'received by carrier': { status: 'in_transit', stage: 'in_transit' },
  // The delivering network's receipt, a minute before its move on to the local depot.
  'received by final mile carrier': { status: 'in_transit', stage: 'in_transit' },
  'delayed': { status: 'in_transit', stage: 'in_transit' },
  'at the local depot': { status: 'in_transit', stage: 'in_transit' },
  // Paack's new delivery day or slot, relayed: the parcel waits at the depot.
  'scheduled for delivery': { status: 'in_transit', stage: 'in_transit' },
  'delivery attempted': { status: 'exception', stage: 'failed_attempt' },
  'carrier label error': { status: 'exception', stage: 'exception' },
  'delivery exception': { status: 'exception', stage: 'exception' },
  'out for delivery': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  'ready for collection': { status: 'in_transit', stage: 'ready_for_pickup' },
  'delivery awaiting collection': { status: 'in_transit', stage: 'ready_for_pickup' },
  'delivered': { status: 'delivered', stage: 'delivered' },
  // The delivering post's return, announced: a round or a delivery can still follow.
  'return to sender': { status: 'exception', stage: 'exception' },
  'return to sender due to error': { status: 'exception', stage: 'exception' },
  // Only seen in the Current Status field, for that return.
  'return in transit': { status: 'exception', stage: 'exception' },
  'returned to sender': { status: 'exception', stage: 'returned' },
};

export function evriStatus(wording: string): ClassifiedStatus | undefined {
  const key = wording.trim().toLowerCase();
  return Object.hasOwn(STATUSES, key) ? STATUSES[key] : undefined;
}

/** Whether the wording says that the parcel is on its way back to its sender. */
export const goesBack = (wording: string): boolean => /^return (?:to sender|in transit)$/i.test(wording.trim());

/** Whether a scan asks the recipient for the import duties, which Evri collects before the parcel leaves. */
export const asksForDuties = (wording: string): boolean => /^payment (?:requested|reminder)$/i.test(wording.trim());

/** What the map says about one scan: Evri's labels carry no code, and the courier's comment can follow in brackets. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => (evriStatus(wording) ?? evriStatus(wording.replace(/ \(.*\)$/, '')))?.stage,
  gaps: [{
    wording: 'attempted processing',
    note: 'Written in the same second as the request for the duty, before it was paid: an attempt and no movement, so the parcel keeps the stage of the scan before it.',
  }],
};
