import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

// Passport's own scans, from the order to its origin processing centre. Their
// clock is Passport's, in UTC.
const OWN: ReadonlyMap<string, Stage> = new Map([
  ['thank you, order information received!', 'registered'],
  ['shipment details sent to passport', 'registered'],
  ['the shipping label has been created', 'registered'],
  ['passport does not have the package yet. your estimated delivery date will be updated once we receive it.', 'registered'],
  ['received at origin processing center', 'accepted'],
  ['scanned at origin processing center', 'accepted'],
  ['processed and preparing for export', 'in_transit'],
  ['shipped from origin processing center', 'in_transit'],
]);

// Partner scans in the partner's words that the shared rules leave without a
// stage or read differently.
const RELAYED: ReadonlyMap<string, Stage> = new Map([
  ['your parcel is in the air and is heading your way.', 'in_transit'],
  ['touchdown! your parcel has landed.', 'in_transit'],
  // Parcel Right's steps around the flight into Australia: its origin facility in the United States, the collection
  // from the airline, the customs check and its clearance, then the sort for delivery.
  ['we’ve received your delivery details. we’ll let you know as soon as your parcel is in our hands.', 'registered'],
  ['we’ve processed your parcel at our origin facility. next, on the move to you!', 'in_transit'],
  ['we’ve collected your parcel from the airline and it’s being processed.', 'in_transit'],
  ['your parcel is being checked by customs. we’ll let you know when it’s cleared.', 'customs'],
  ['all clear! your parcel’s passed customs and is ready for the next leg.', 'in_transit'],
  ['we’ve got your parcel and it’s been sorted for delivery.', 'in_transit'],
  // The morning of the round, hours before the delivery.
  ['it’s happening, your parcel will be delivered today. get ready!', 'out_for_delivery'],
  ['your parcel’s left the transfer country and is back on the move.', 'in_transit'],
  // Towards the delivery depot, the afternoon before the round.
  ['your parcel’s on its way to you, almost there!', 'in_transit'],
  ['parcel received by uniuni', 'in_transit'],
  ['your parcel has been assigned to a delivery driver', 'in_transit'],
  // UniUni's driver on the round, between the driver's assignment and the delivery.
  ['parcel is out for delivery', 'out_for_delivery'],
  ['received from prior carrier', 'in_transit'],
  // Canada's clearance and line haul, then FleetOptics' terminal scan, its driver's round and the delivery.
  ['customs cleared', 'in_transit'],
  ['in transit in destination country', 'in_transit'],
  // The parcel with the carrier of the last mile, which Passport does not name.
  ['in transit with last mile carrier', 'in_transit'],
  ['parcel scanned at fleetoptics terminal', 'in_transit'],
  ['driver started route', 'out_for_delivery'],
  // The round ended without the delivery: the parcel waits for a later one.
  ['delivery delay', 'in_transit'],
  ['delivered', 'delivered'],
  // Parcel Right's delivery in Australia.
  ['delivered! your parcel has arrived. enjoy!', 'delivered'],
  // On its way to Passport's processing centre, between the label and the centre's departure scan, with no place.
  ['on the way to processing center', 'in_transit'],
  // A line's rows as "<milestone>. <step>": the origin warehouse's receipt, an acceptance as at Passport's origin
  // processing centre, then its processing, an intermediate warehouse, the way to the airport, the destination's
  // customs, which ends with its release or its hand-over to the last mile, the destination office and a delivery
  // office's branch, all on the way.
  ['origin warehouse. received at origin warehouse', 'accepted'],
  ['origin warehouse. processed', 'in_transit'],
  ['wi – intermediate warehouse. package reception at intermediate warehouse', 'in_transit'],
  ['wi – intermediate warehouse. processed', 'in_transit'],
  ['in transit to destination country. in transit to the airport', 'in_transit'],
  ['destination customs. received by destination customs', 'customs'],
  ['destination customs. released', 'in_transit'],
  ['destination customs. hand over to last mile provider', 'in_transit'],
  ['received in destination office. transit to the destination office', 'in_transit'],
  ['received in destination office. sorting center', 'in_transit'],
  ['received in destination office. received by last mile provider', 'in_transit'],
  ['delivery office. received at branch', 'in_transit'],
  // The same line's other rows, with the stages MailAmericas's map gives its milestones and steps: the airline's
  // hand-over is an arrival, the way back an exception until the sender has the parcel.
  ['order created. label generated', 'registered'],
  ['arrived to destination country. delivered by airline', 'in_transit'],
  ['wi – intermediate warehouse. container reception', 'in_transit'],
  ['received in destination office. deliver to distributor', 'in_transit'],
  ['received in destination office. route rectification', 'in_transit'],
  ['delivery office. container entry to branch', 'in_transit'],
  ['delivery office. package checked', 'in_transit'],
  ['delivery office. in distribution with postman', 'out_for_delivery'],
  ['delivery office. wrong delivery address', 'failed_attempt'],
  ['last mile return. dropped off at branch', 'failed_attempt'],
  ['delivery office. returned for failed delivery', 'exception'],
  ['return-destruction. received at return warehouse', 'exception'],
  ['return-destruction. package ready for destroy', 'exception'],
]);

// The page writes its apostrophes curly; a straight one reads the same.
const wordingOf = (description: string) => normalizeStatusWording(description.replaceAll("'", '’'));

/**
 * The partners whose scans Passport converts to UTC, as its own, by catalog id: UniUni, FleetOptics and Parcel Right,
 * DAI Post's Australian brand. It relays the others' wall clocks under the same UTC label.
 */
export const PASSPORT_UTC_PARTNERS: ReadonlySet<string> = new Set(['uniuni', 'fleetoptics', 'dai-post']);

/** Whether a scan is in Passport's own wording, which keeps Passport's UTC clock. */
export function passportOwnWording(description: string): boolean {
  return OWN.has(wordingOf(description));
}

/** The stage the map gives a wording, if it knows it. */
export function passportScanStage(description: string): Stage | undefined {
  const wording = wordingOf(description);
  return OWN.get(wording) ?? RELAYED.get(wording);
}

/**
 * A scan's stage from the map, else from the shared wording rules. Wording
 * neither knows stays without a stage, so it remains visible for review.
 */
export function passportStage(description: string): ClassifiedWording | null {
  const mapped = passportScanStage(description);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The scans carry wording only. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : passportScanStage(wording)),
  gaps: [],
};
