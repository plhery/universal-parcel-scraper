import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

const WORDING = new Map<string, ClassifiedStatus>([
  ['Posting/Collection', { status: 'in_transit', stage: 'accepted' }],
  ['Departure from inward office of exchange', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrival at Office of Exchange', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrival at outward office of exchange', { status: 'in_transit', stage: 'in_transit' }],
  ['Ready for dispatch', { status: 'in_transit', stage: 'in_transit' }],
  ['Handed over to a transport company', { status: 'in_transit', stage: 'in_transit' }],
  // A forwarder taking the item over after the international post office handed it on, then its loadings.
  ['Handed over to Forwarder', { status: 'in_transit', stage: 'in_transit' }],
  ['Loaded', { status: 'in_transit', stage: 'in_transit' }],
  ['Received by Air carriers', { status: 'in_transit', stage: 'in_transit' }],
  ['Departure from the Airport', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrival at Destination Airport', { status: 'in_transit', stage: 'in_transit' }],
  ['Delivered to Destination Post', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrival at inward office of exchange', { status: 'in_transit', stage: 'in_transit' }],
  ['Ready for customs clearance', { status: 'in_transit', stage: 'customs' }],
  // Customs let the item go: it moves on.
  ['Released from Customs', { status: 'in_transit', stage: 'in_transit' }],
  // The delivering office's morning scan, minutes or hours before the delivery, as 배달준비 is on the domestic page.
  ['Delivery preparation', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Unsuccessful delivery', { status: 'exception', stage: 'failed_attempt' }],
  // The item goes back: the scans after it are the way to its sender.
  ['Return to sender', { status: 'exception', stage: 'exception' }],
  ['Delivery complete', { status: 'delivered', stage: 'delivered' }],
  // Domestic wording.
  ['운송장출력', { status: 'pending', stage: 'registered' }],
  ['집하완료', { status: 'in_transit', stage: 'accepted' }],
  ['인수완료', { status: 'in_transit', stage: 'accepted' }],
  ['접수', { status: 'in_transit', stage: 'accepted' }],
  ['발송', { status: 'in_transit', stage: 'in_transit' }],
  ['도착', { status: 'in_transit', stage: 'in_transit' }],
  ['배달준비', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // "Not delivered": the round failed, with its reason after it, and another follows.
  ['미배달', { status: 'exception', stage: 'failed_attempt' }],
  ['배달완료', { status: 'delivered', stage: 'delivered' }],
]);

export function koreaPostStatus(description: string): ClassifiedStatus | undefined {
  return WORDING.get(description);
}

// Sea mail's sailing schedule, listed among the scans at the dates the ship is due: no scan.
const NOTICES = new Set(['Expected departure date from the port', 'Expected arrival time to the port']);
const NOTICE_NOTE = "The ship's planned departure or arrival for sea mail, listed at its date: no scan, so it keeps the stage of the scan before it.";

/** Whether a label is a notice that keeps the stage of the scan before it. */
export const isKoreaPostNotice = (description: string): boolean => NOTICES.has(description);

const STAGE_BY_WORDING = new Map<string, Stage>([...WORDING].map(([label, status]) => [normalizeStatusWording(label), status.stage]));

/** What the map says about one scan: its label, as the adapter reads it, without what the page writes after it in brackets or after an asterisk. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => STAGE_BY_WORDING.get(wording) ?? STAGE_BY_WORDING.get(wording.replace(/\s*[(*].*$/, '')),
  gaps: [...NOTICES].map((label) => ({ wording: normalizeStatusWording(label), note: NOTICE_NOTE })) };
