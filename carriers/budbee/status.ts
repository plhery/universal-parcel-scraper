import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { statusMap as instabox } from '../instabox/status.js';

/** The tracker's two kinds of order: to a locker, or to the door. They share state names and not their meaning. */
export type BudbeeOrderType = 'BOX' | 'DELIVERY';

const STAGES: Readonly<Record<string, Stage>> = {
  'BOX/NotStarted': 'registered',
  'BOX/Pending': 'registered',
  'BOX/Collected': 'in_transit',
  'BOX/CollectedShippingLabel': 'in_transit',
  'BOX/DroppedOff': 'in_transit',
  // In the locker; `PickedUp` is the recipient taking it out.
  'BOX/Delivered': 'ready_for_pickup',
  'BOX/PickedUp': 'delivered',
  'BOX/Undelivered': 'exception',
  'BOX/ReturnedToTerminal': 'in_transit',
  'BOX/ReturnedToMerchant': 'returned',
  'DELIVERY/NotStarted': 'registered',
  'DELIVERY/OnRouteCollection': 'registered',
  'DELIVERY/Collected': 'in_transit',
  'DELIVERY/CollectedShippingLabel': 'in_transit',
  'DELIVERY/CrossDocked': 'in_transit',
  'DELIVERY/OnRouteDelivery': 'out_for_delivery',
  'DELIVERY/Delivered': 'delivered',
  'DELIVERY/Miss': 'failed_attempt',
  'DELIVERY/Backordered': 'exception',
  'DELIVERY/ReturnedToTerminal': 'in_transit',
  'DELIVERY/ReturnedToMerchant': 'returned',
};

// The tracker shows a waiting parcel under this label, not under its state's name.
const TEXTS: Readonly<Record<string, string>> = { 'BOX/Delivered': 'Ready to be picked up' };

/** A state as this map keys it. */
export const stateCode = (type: BudbeeOrderType, state: string): string => `${type}/${state}`;

/** The words of a state's name: "OnRouteDelivery" reads "On route delivery". */
export function stateText(type: BudbeeOrderType, state: string): string {
  const words = state.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return TEXTS[stateCode(type, state)] ?? words.charAt(0).toUpperCase() + words.slice(1);
}

// "We have received your parcel from {merchant}" in each language of the tracker's script.
const RECEIVED = [
  /^Vi har mottagit ditt paket från (.+)$/iu, /^Vi har modtaget din pakke fra (.+)$/iu, /^Vi har mottatt pakken din fra (.+)$/iu,
  /^Olemme vastaanottaneet tilauksesi kaupasta (.+)$/iu, /^We hebben je aankopen van (.+) ontvangen$/iu, /^We have received your parcel from (.+)$/iu,
];

/** The shop Budbee says it received the parcel from, or null for any other message. */
export function receivedFrom(wording: string): string | null {
  return RECEIVED.map(pattern => pattern.exec(wording)?.[1]).find(Boolean) ?? null;
}

/**
 * Budbee's lockers run on Instabox's system, so the words of its tracker are read in a locker parcel's history. A door
 * delivery's messages open with the shop's notice in the same words, then tell the receipt in Budbee's own.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code && Object.hasOwn(STAGES, code) ? STAGES[code] : code ? undefined
    : receivedFrom(wording) ? 'accepted' : instabox.stage(null, wording)),
  gaps: [],
};
