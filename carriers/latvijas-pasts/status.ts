import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Latvijas Pasts names each scan with a numeric event code and words it in the
 * requested language. Its own offices and the foreign posts' events it relays
 * share one code list; items it carries for shops through a transit location
 * have named codes of their own. Several codes read as the wrong milestone to the shared
 * classifier: "Item returned from Customs" is a release, not a return.
 */
const EVENTS: Readonly<Record<string, Stage>> = {
  // Electronic data: the item is announced, not yet handed over.
  1112: 'registered',
  1114: 'registered',
  1: 'accepted',
  78: 'accepted',
  2: 'in_transit',
  3: 'in_transit',
  // Presented to customs at the office of exchange; code 7 is its release, and code 38 a destination's customs
  // handing a foreign post's item back to it, between the information sent to customs and the next facility.
  4: 'customs',
  7: 'in_transit',
  38: 'in_transit',
  // An item from abroad: held in temporary storage under customs supervision, the recipient told
  // by SMS about its clearance, then cleared for delivery.
  1136: 'customs',
  1150: 'customs',
  1137: 'in_transit',
  // The item waiting at the outward office of exchange, after customs released it and before it is sent abroad (UPU's
  // EXD, which Ukrposhta reports under the same code).
  24100: 'in_transit',
  8: 'in_transit',
  12: 'in_transit',
  30: 'in_transit',
  32: 'in_transit',
  33: 'in_transit',
  35: 'in_transit',
  69: 'in_transit',
  72: 'in_transit',
  // A foreign post's delivery facility holds the item: it does not say the recipient can collect it (75 does).
  73: 'in_transit',
  77: 'in_transit',
  1113: 'in_transit',
  1120: 'in_transit',
  // Redirected, then relabelled for its new address: the item goes on there.
  1126: 'in_transit',
  1127: 'in_transit',
  39: 'out_for_delivery',
  36: 'failed_attempt',
  // The delivery office printed the invitation to collect the item there, or sent it by SMS.
  1134: 'ready_for_pickup',
  1121: 'ready_for_pickup',
  // A foreign post's item waiting at its collection point, UPU's EDH.
  75: 'ready_for_pickup',
  37: 'delivered',
  // Items carried for shops through a transit location: announced, received there, sent on to the
  // destination country, then its last mile. Passing the last mile's customs is the release, and the last mile's
  // delivery to the recipient ends it.
  EVENT_TRANSIT_NOTIFY: 'registered',
  EVENT_TRANSIT_ASN: 'registered',
  EVENT_TRANSIT_ARRIVAL: 'accepted',
  EVENT_TRANSIT_POST_COLLECTION: 'in_transit',
  EVENT_TRANSIT_DEPARTURE: 'in_transit',
  EVENT_LAST_MILE_ARRIVAL: 'in_transit',
  EVENT_LAST_MILE_CUSTOMS: 'in_transit',
  EVENT_LAST_MILE_DELIVERED: 'delivered',
};

/** The stage Latvijas Pasts' event code gives a scan, if the map knows it. */
export function latvijasPastsCodeStage(code: string): Stage | undefined {
  return Object.hasOwn(EVENTS, code) ? EVENTS[code] : undefined;
}

/**
 * A scan's stage from its code, else from the shared wording rules. Wording
 * neither knows stays without a stage, so it remains visible for review.
 */
export function latvijasPastsStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = latvijasPastsCodeStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Every scan carries a code; the map reads the code alone. */
export const statusMap: CarrierStatusMap = {
  stage: code => (code ? latvijasPastsCodeStage(code) : undefined),
  gaps: [],
};
