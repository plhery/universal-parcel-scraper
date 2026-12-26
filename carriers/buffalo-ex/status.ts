import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

// A depot, warehouse or bag the row names in square brackets.
const NAMED = String.raw`\[[^\]]{1,40}\]`;

/**
 * BUFFALO's tracker words each row as a short sentence, some with the depot in square brackets,
 * and shows the local courier's own scans after the hand-over. The providers relay the same rows.
 * The map reads the sentences `statuses.json` records, in `normalizeStatusWording` form.
 */
const WORDINGS: readonly (readonly [RegExp, Stage])[] = [
  [/^order confirmed$/u, 'registered'],
  [/^enter warehouse$/u, 'accepted'],
  [new RegExp(`^scanned in at buffalo china warehouse(?:: ?${NAMED})?$`, 'u'), 'accepted'],
  [/^(?:outbound from buffalo china warehouse|out of warehouse)$/u, 'in_transit'],
  // Waiting for the airline to confirm the flight's departure, the day after it left the warehouse.
  [/^awaiting departure confirmation$/u, 'in_transit'],
  [/^(?:international|air) shipping$/u, 'in_transit'],
  [/^(?:arrival at south africa customs|at destination|clearance|tax paid)$/u, 'customs'],
  // South African customs releasing the parcel: BUFFALO's airport depot collects it next.
  [/^clearance finished$/u, 'in_transit'],
  [/^customs vat and duty can be paid now, please pay in time$/u, 'customs'],
  [/^inbound$/u, 'in_transit'],
  [/^air dc (?:ready to collect|collected|received) the parcel$/u, 'in_transit'],
  [/^buffalo airport warehouse received$/u, 'in_transit'],
  [new RegExp(`^buffalo ${NAMED} received$`, 'u'), 'in_transit'],
  [/^transit the parcel from [a-z]{2,10} to [a-z]{2,10}$/u, 'in_transit'],
  [/^[a-z]{2,10} dc received the parcel$/u, 'in_transit'],
  [new RegExp(`^pack completed in ${NAMED}(?:${NAMED})?$`, 'u'), 'in_transit'],
  [new RegExp(`^in transit from ${NAMED} to ${NAMED}$`, 'u'), 'in_transit'],
  [new RegExp(`^(?:receive in|transit to buffalo) ${NAMED}$`, 'u'), 'in_transit'],
  // At the depot minutes before a driver takes the parcel: not the round itself.
  [/^dispatching$/u, 'in_transit'],
  [/^driver pick the order$/u, 'out_for_delivery'],
  // The hand-over to a local courier, whose own scans follow.
  [/^(?:transit to thirdparty express|waybill imported|scanned into depot at(?: .{1,60})?)$/u, 'in_transit'],
  // A depot leaving the parcel for the courier's hand-over: "Outbound and start the next transfer phase".
  [/^outbound and start the next transfer phase$/u, 'in_transit'],
  // The local courier's rows, its depot named after "Site:": its collection from BUFFALO, its depot's scan, its round
  // and a delivery that failed, with the courier's reason after it. An empty field for the depot is left out of results.
  [/^the parcel has been picked up from buffalo\.(?: site: .{1,80})?$/u, 'in_transit'],
  [/^the parcel has been scanned into depot\. site: .{1,80}$/u, 'in_transit'],
  [/^the parcel out ?bound for delivery\. site: .{1,80}$/u, 'out_for_delivery'],
  [/^delivery failed\. site: .{1,80}, failure reason ?[:：] ?.{1,80}$/u, 'failed_attempt'],
  [/^(?:scan vehicle departure|in trip)$/u, 'out_for_delivery'],
  // The courier's parcel back at the depot undelivered after a round; it leaves again on the next.
  [/^returns$/u, 'failed_attempt'],
  // A depot taking the parcel back from the courier: no round goes on.
  [new RegExp(`^returned to buffalo warehouse${NAMED}$`, 'u'), 'exception'],
  [/^client received$/u, 'delivered'],
  // The sender has the parcel back.
  [/^delivered returned to sender$/u, 'returned'],
];

/**
 * BUFFALO recording an address the seller or the recipient corrected, each part as `{City: old}>>{new}`: the delivery's
 * details change and the parcel does not move, so its row keeps the stage it had. A result keeps the words ahead of the colon.
 */
const CORRECTED = normalizeStatusWording('Client Correct the Information');
const CORRECTED_NOTE = 'The delivery address corrected, with its old and new parts after the colon: the parcel did not move, so it keeps the stage it had.';

function mapped(wording: string): Stage | undefined {
  return WORDINGS.find(([pattern]) => pattern.test(wording))?.[1];
}

/** A row's stage: the map, else the shared wording rules, else nothing. */
export function buffaloStage(description: string): ClassifiedWording | null {
  const stage = mapped(normalizeStatusWording(description));
  if (stage) return { stage, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : mapped(wording)),
  gaps: [],
  gapNote: (_code, wording) => (wording.startsWith(CORRECTED) ? CORRECTED_NOTE : undefined),
  wholeWording: true,
};
