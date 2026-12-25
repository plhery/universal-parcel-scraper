import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { courierItStage } from '../courier-it/status.js';

/**
 * The event names PostNet's tracker shows for its waybills. Its own events
 * name the PostNet in brackets after the event. A waybill is created at the
 * PostNet the sender hands the parcel in at. Older waybills show Courier IT's
 * events, which its map reads. A waybill a business sender creates names the
 * business instead, and the courier picks the parcel up from it later.
 */
const NAMES: ReadonlyMap<string, Stage> = new Map([
  ['shipment created', 'accepted'],
  ['ready for collection', 'ready_for_pickup'],
  ['customer collection', 'delivered'],
  ['shipment record created', 'registered'],
  ['picked up from shipper', 'accepted'],
  ['departed operations facility – in transit', 'in_transit'],
  ['shipment inbound received', 'in_transit'],
  ['out for delivery', 'out_for_delivery'],
]);
/** A waybill created at a PostNet, which takes the parcel in there. */
const CREATED_AT_POSTNET = /^shipment created\s*\(\s*shipment created at postnet\b/i;

/** The courier's delivery to a PostNet, not to a person. */
export const AT_POSTNET = /^shipment delivered to\s+postnet\b/i;

/** The event name of a description: what comes before its bracketed detail. */
export function postNetEventName(description: string): string {
  return description.replace(/\s*\(.*\)\s*$/, '');
}

/** The stage the map gives an event name, if it knows it. */
export function postNetStage(name: string): Stage | undefined {
  const stage = NAMES.get(normalizeStatusWording(postNetEventName(name)));
  // A business sender's waybill is only registered until the courier picks the parcel up.
  if (stage === 'accepted' && /^shipment created\s*\(/i.test(name) && !CREATED_AT_POSTNET.test(name)) return 'registered';
  // The courier brings the parcel to the PostNet its recipient collects it from: "Shipment delivered to PostNet".
  if (!stage && AT_POSTNET.test(name)) return 'ready_for_pickup';
  // The delivery names who took the parcel: "Shipment delivered to Example Person".
  if (!stage && /^shipment delivered to\s+\S/i.test(name)) return 'delivered';
  return stage ?? courierItStage(name);
}

/** The events carry no code; the event name sets the stage. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : postNetStage(wording)),
  gaps: [],
};
