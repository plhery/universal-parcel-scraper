/**
 * FedEx status vocabulary.
 *
 * The tracking reply carries two signals per shipment and per scan: a short
 * machine code (`keyStatusCD` on the package, `statusCD` on a scan) and
 * English prose (`keyStatus`, `status`, `scanDetails`). The code is read
 * first; the prose is matched on substrings because FedEx re-words it freely.
 * A `delivered` code is terminal and outranks an intuitive translation of the
 * wording, the way the tracking page itself treats it.
 *
 * Code provenance: `DE` and `DY` drive the page's own delivery-exception and
 * delay flags, `DL`/`OD`/`OC`/`PU`/`AR`/`DP` come from the page bundle and
 * FedEx's tracking documentation; `IT`/`SE`/`CA` match the official Track API
 * vocabulary (prior art). `AC` to `TR`, and what a detail changes under a
 * code, come from the scan codes in FedEx's Web Services developer guide
 * (linked in the README). `statuses.json` holds the full list.
 *
 * Hold at location: FedEx documents `HP` as "Ready for pickup (Hold at
 * Location)", and the page puts an `HL` package on its "Ready for pickup"
 * step. `RR` (delivery option requested) and `HA` (hold request accepted)
 * come before, while the parcel still travels to the location. A hold for a
 * problem, such as clearance or a wrong address, carries another code (`SE`,
 * `DE`, `CD`) and is never read as ready for pickup.
 */
import type { CarrierStatus } from '../../core/result/index.js';
import { trackingLanguageStage, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** Package and scan codes, uppercased, to the product stage. */
export const FEDEX_CODE_STAGE: Readonly<Record<string, Stage>> = {
  OC: 'registered',
  PU: 'accepted',
  // The sender dropped the parcel off at a FedEx location, after its last pickup of the day at times.
  DO: 'accepted',
  AR: 'in_transit',
  DP: 'in_transit',
  IT: 'in_transit',
  RR: 'in_transit',
  HA: 'in_transit',
  // FedEx corrected the address at a facility, at the instant of an arrival there; the parcel goes on.
  AS: 'in_transit',
  // FedEx's own facilities, the posts it hands parcels to, and another carrier's or unit's leg.
  AC: 'in_transit',
  AF: 'in_transit',
  AX: 'in_transit',
  CC: 'in_transit',
  FD: 'in_transit',
  IX: 'in_transit',
  LO: 'in_transit',
  OF: 'in_transit',
  SF: 'in_transit',
  TR: 'in_transit',
  IP: 'accepted',
  PX: 'accepted',
  OX: 'registered',
  CD: 'customs',
  CP: 'customs',
  CU: 'customs',
  OD: 'out_for_delivery',
  HL: 'ready_for_pickup',
  HP: 'ready_for_pickup',
  DL: 'delivered',
  DE: 'failed_attempt',
  DY: 'exception',
  SE: 'exception',
  CA: 'exception',
  RS: 'exception',
};

// The shipper has the parcel again: "Delivered — Package returned to shipper", or an undeliverable one
// FedEx sends back under another number, whose own scans end here ("… - Returned to shipper").
const RETURNED = /\breturned to (?:the )?(?:shipper|sender)\b/i;
// The way back: "Returning package to shipper" (RS), and the reasons that end in "Returning to shipper".
const WAY_BACK = /\breturn(?:ing)? (?:(?:the )?(?:package|shipment) )?to (?:the )?(?:shipper|sender)\b|\bbeing returned to (?:the )?(?:shipper|sender)\b/i;
/** Whether a scan starts the parcel's way back to its shipper, by its code or its words. */
export function fedexStartsReturn(code: string | null, wording: string): boolean {
  return WAY_BACK.test(wording) || (code === 'RS' && !RETURNED.test(wording));
}
// A later delivery day asked for, as FedEx words it under its delivery-exception code (DE) too: nobody
// tried to deliver, so the parcel goes on in transit, as it does after a delivery option requested (RR).
const DATE_REQUEST_TERMS = ['future delivery requested', 'a request was made to change this delivery date'];

/** Whether FedEx's wording is a request for a later delivery day rather than a failed delivery. */
export function fedexDateRequest(text: string): boolean {
  const value = text.toLocaleLowerCase('en-US');
  return DATE_REQUEST_TERMS.some((term) => value.includes(term));
}
// What FedEx lists under its delivery-exception code though no round failed: the parcel goes on to another
// address, a pickup location or an agent, a day is set, or something holds it at the facility.
const STILL_COMING = /\b(?:rerouted to|redirecting shipment|redirected as requested|hold at location request accepted|tendered to authorized agent|appointment date .*\bset)\b/i;
const HELD_BACK = /^delivery delay\b|\b(?:unable to hold at|returned to facility for inspection|retrieved shipment|package held for|payment or package not ready|awaiting (?:additional|further)|delivery delayed|delay beyond our control|handling per shipper)\b/i;
const FAILED_ATTEMPT_TERMS = [
  'delivery exception',
  'delivery attempted',
  'delivery attempt',
  'we missed you',
  'customer not available',
  'business closed',
  'not delivered',
  'unable to deliver',
  'delivery not attempted',
];
const EXCEPTION_TERMS = [
  'shipment exception',
  'exception',
  'delayed',
  'delay',
  'damaged',
  'lost',
  'held',
  'action required',
  'clearance delay',
  'shipment cancelled',
  'order cancelled',
];
const READY_FOR_PICKUP_TERMS = ['ready for pickup', 'for recipient pickup', 'held at delivery office'];
// A P.O. box parcel at the post office, for the recipient to collect there, though it comes as a delivery exception (DE).
const AT_POST_OFFICE = /\bp\.? ?o\.? box package available for pickup\b/i;
// Another carrier's hands, or a broker's, not the recipient's.
const TO_CARRIER = /\bdelivered to (?:the )?interline carrier\b/i;
const FOR_BROKER = /\bready for pickup by\b.*\bbroker\b/i;
const DELIVERED_TERMS = ['delivered', 'signed for', 'left at', 'received by'];
const CUSTOMS_TERMS = ['clearance', 'customs'];
const OUT_FOR_DELIVERY_TERMS = ['out for delivery', 'on fedex vehicle for delivery', 'on vehicle for delivery'];
const REGISTERED_TERMS = [
  'shipment information sent',
  'information sent to fedex',
  'label created',
  'manifest',
  'initiated',
  'order created',
];
// "In FedEx possession — At FedEx location": FedEx has taken the parcel in at one of its
// locations. A hold for the recipient carries its own codes (HL, HP) and wording. "Arrived at
// FedEx location" is the wording of AR, a hub arrival in transit, and stays one without its code.
const ACCEPTED_TERMS = ['picked up', 'pickedup', 'tendered at fedex', 'accepted at', 'in fedex possession', 'dropped off at fedex'];
const IN_TRANSIT_TERMS = [
  'in transit',
  'on the way',
  'departed fedex location',
  'departed',
  'arrived',
  'at local fedex facility',
  'at destination sort facility',
  // Customs let the parcel go: "International shipment release - Import" (or "- Export").
  'international shipment release',
  // FedEx's origin facility after the pickup: "At FedEx origin facility", "Left FedEx origin facility".
  'fedex origin facility',
  'left fedex',
  // A delivery option the recipient asked for (code RR) while the parcel still travels.
  'delivery option requested',
  // An address FedEx corrected (code AS) on the way.
  'address corrected',
];

/**
 * Classify FedEx status prose. Returns null when nothing matches, so callers
 * can fall back to the code or leave an event unstaged rather than invent a
 * stage. `hasEvents` reports an existing scan history, which makes
 * unrecognized wording "moving" rather than "unknown".
 */
export function fedexStage(text: string): Stage | null {
  const value = text.toLocaleLowerCase('en-US');
  if (!value) return null;
  if (WAY_BACK.test(value)) return 'exception';
  if (RETURNED.test(value)) return 'returned';
  if (fedexDateRequest(value) || TO_CARRIER.test(value)) return 'in_transit';
  if (FOR_BROKER.test(value)) return 'customs';
  if (value.includes('unable to hold at')) return 'exception';
  if (AT_POST_OFFICE.test(value)) return 'ready_for_pickup';
  if (FAILED_ATTEMPT_TERMS.some((term) => value.includes(term))) return 'failed_attempt';
  if (READY_FOR_PICKUP_TERMS.some((term) => value.includes(term))) return 'ready_for_pickup';
  if (DELIVERED_TERMS.some((term) => value.includes(term))) return 'delivered';
  if (OUT_FOR_DELIVERY_TERMS.some((term) => value.includes(term))) return 'out_for_delivery';
  // A customs line the shared rules read as cleared ("Cleared customs") is a step in transit.
  if (CUSTOMS_TERMS.some((term) => value.includes(term))) return trackingLanguageStage(text) === 'in_transit' ? 'in_transit' : 'customs';
  if (EXCEPTION_TERMS.some((term) => value.includes(term))) return 'exception';
  if (REGISTERED_TERMS.some((term) => value.includes(term))) return 'registered';
  if (ACCEPTED_TERMS.some((term) => value.includes(term))) return 'accepted';
  if (IN_TRANSIT_TERMS.some((term) => value.includes(term))) return 'in_transit';
  return null;
}

export function statusForStage(stage: Stage): CarrierStatus {
  if (stage === 'delivered') return 'delivered';
  if (stage === 'out_for_delivery' || stage === 'ready_for_pickup') return 'out_for_delivery';
  if (stage === 'exception' || stage === 'failed_attempt' || stage === 'returned') return 'exception';
  if (stage === 'registered' || stage === 'pending') return 'pending';
  return 'in_transit';
}

/**
 * The result-level status for a package code plus its prose. The code wins,
 * except that an unmapped code falls back to the wording, and unrecognized
 * wording on a shipment that already has scans reads as moving.
 */
export function fedexStatus(code: string, text: string, hasEvents = false): CarrierStatus {
  const stage = fedexScanStage(code.toUpperCase() || null, text);
  if (stage) return statusForStage(stage);
  // Unrecognized wording only means "moving" once the shipment has scans.
  return hasEvents ? 'in_transit' : 'unknown';
}

/** A scan's stage: its code's, else its wording's, or undefined when neither gives one. */
export function fedexScanStage(code: string | null, wording: string): Stage | undefined {
  if (fedexStartsReturn(code, wording)) return 'exception';
  if (RETURNED.test(wording)) return 'returned';
  if (code === 'DE' && (fedexDateRequest(wording) || STILL_COMING.test(wording))) return 'in_transit';
  if (code === 'DE' && HELD_BACK.test(wording)) return 'exception';
  if (code === 'DE' && AT_POST_OFFICE.test(wording)) return 'ready_for_pickup';
  // The parcel handed to customs carries the code of any movement: "On the way — Package available for clearance".
  if (code === 'IT' && /\bpackage available for clearance\b/i.test(wording)) return 'customs';
  return (code && Object.hasOwn(FEDEX_CODE_STAGE, code) ? FEDEX_CODE_STAGE[code] : undefined) ?? fedexStage(wording) ?? undefined;
}

/**
 * What the map says about one scan. A scan keeps its code, which stages it as the parser does
 * when the map knows the code. The wording stages a scan whose code the map does not know, and
 * one stored or relayed without a code.
 */
export const statusMap: CarrierStatusMap = {
  stage: fedexScanStage,
  returnTrip: "After Returning package to shipper, FedEx's movements are the parcel on its way back to its shipper, and its delivery is the shipper's.",
  startsReturn: fedexStartsReturn,
  gaps: [{
    wording: 'we have your package',
    note: "FedEx's package summary, which a host can store as a row without a code: its code stages it, in transit under IT, else the newest scan, In FedEx possession or the pickup.",
  }, {
    // A delivery day FedEx moved with the shipper, as the page's "Delivery updated" notes one: no scan of its own.
    code: 'US',
    wording: 'scheduled delivery updated — we have worked with the shipper to schedule your delivery',
    note: 'A notice that the delivery day moved, with no scan of its own: the parcel keeps the stage of the scan before it.',
  }],
};
