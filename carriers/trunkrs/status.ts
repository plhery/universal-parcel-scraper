import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** The `stateName` values Trunkrs' tracking page knows. A code of its own missing here falls to the wording rules. */
const STATES: ReadonlyMap<string, Stage> = new Map([
  ['DATA_RECEIVED', 'registered'], // The shop has announced the parcel; the page shows it as expected.
  ['DATA_PROCESSED', 'registered'],
  ['PICKUP_DRIVER_ASSIGNED', 'registered'], // A driver is to fetch it at the shop.
  ['PICKUP_ACCEPTED_BY_DRIVER', 'registered'],
  ['PICKUP_PICKED_UP', 'accepted'],
  ['PICKUP_ARRIVED_ON_TIME', 'in_transit'], // The round from the shop reached Trunkrs' hub.
  ['LINEHAUL_IN_TRANSIT', 'in_transit'],
  ['LINEHAUL_ARRIVED_ON_TIME', 'in_transit'],
  ['SHIPMENT_SORTED', 'in_transit'],
  ['SHIPMENT_SORTED_AT_SUB_DEPOT', 'in_transit'],
  ['SHIPMENT_DELAYED_AFTER_SORTED', 'in_transit'], // Held at the hub until the next working day.
  ['SHIPMENT_DELAYED_AFTER_SORTED_AT_SUB_DEPOT', 'in_transit'],
  ['EXCEPTION_SHIPMENT_MISS_SORTED', 'in_transit'], // In another region's depot, delivered the next working day.
  ['EXCEPTION_PICKUP_ARRIVED_LATE', 'in_transit'],
  ['EXCEPTION_LINEHAUL_ARRIVED_LATE', 'in_transit'],
  ['SHIPMENT_ACCEPTED_BY_DRIVER', 'out_for_delivery'], // "On its way" on the page.
  ['SHIPMENT_DELIVERED', 'delivered'],
  ['SHIPMENT_DELIVERED_TO_NEIGHBOR', 'delivered'],
  ['SHIPMENT_NOT_DELIVERED', 'failed_attempt'],
  // The way back to the shop, an exception until the shop has the parcel.
  ['RETURN_SHIPMENT_TO_SENDER', 'exception'],
  ['RETURN_ASSIGNED_TO_LINEHAUL', 'exception'],
  ['RETURN_ACCEPTED_BY_DRIVER', 'exception'],
  ['RETURN_ACCEPTED_BY_TRUNKRS', 'exception'],
  ['RETURN_ASSIGNED_TO_PICKUP', 'exception'],
  ['RETURN_ACCEPTED_BY_PICKUP_DRIVER', 'exception'],
  ['RETURN_ACCEPTED_BY_SENDER', 'returned'],
  ['EXCEPTION_PICKUP_REFUSED_BY_DRIVER', 'exception'],
  ['EXCEPTION_PICKUP_NOT_PICKED_UP', 'exception'],
  ['EXCEPTION_SHIPMENT_NOT_ARRIVED', 'exception'], // Announced, but not at the hub: the page sends the reader to the shop.
  ['EXCEPTION_LINEHAUL_NOT_ON_LINEHAUL', 'exception'],
  ['EXCEPTION_SHIPMENT_DECLINED_BY_DRIVER', 'exception'],
  ['EXCEPTION_SHIPMENT_MISSING', 'exception'],
  ['EXCEPTION_SHIPMENT_LOST', 'exception'],
  ['EXCEPTION_SHIPMENT_INVESTIGATE', 'exception'],
  ['EXCEPTION_RETURN_NOT_ACCEPTED_BY_LINEHAUL', 'exception'],
  ['EXCEPTION_RETURN_NOT_ACCEPTED_BY_PICKUP', 'exception'],
  ['EXCEPTION_RETURN_NOT_ACCEPTED_BY_SENDER', 'exception'],
  ['EXCEPTION_SHIPMENT_CANCELLED_BY_SENDER', 'exception'],
  ['EXCEPTION_SHIPMENT_CANCELLED_BY_TRUNKRS', 'exception'],
  ['EXCEPTION_SHIPMENT_DESTROYED', 'exception'],
  ['SHIPMENT_TO_BE_DESTROYED', 'exception'],
  ['ADDRESS_CHANGE_REQUIRED', 'exception'], // The page asks the recipient for another address.
]);

/** What the recipient, the shop or Trunkrs' staff changed about a parcel that stays where it was. */
const CHANGES: ReadonlyMap<string, string> = new Map([
  ['CHANGE_SHIPMENT_POST_PONED', 'The delivery was moved to a later day; the parcel keeps its stage.'],
  ['CHANGE_SHIPMENT_ADDRESS_CHANGED', 'The delivery address was changed; the parcel keeps its stage.'],
  ['CHANGE_SHIPMENT_NEIGHBOUR_CHANGED', 'The neighbour named for the delivery was changed; the parcel keeps its stage.'],
  ['CUSTOMER_SERVICE_OVERRULE', 'Customer service corrected the record by hand; the parcel keeps its stage.'],
  ['PARTNER_OVERRULE', 'A partner corrected the record by hand; the parcel keeps its stage.'],
]);

/** The page's own words for the states it shows, and plain ones for a changed delivery. The other states read as their code does. */
const WORDS: ReadonlyMap<string, string> = new Map([
  ['DATA_RECEIVED', 'Shipment expected'],
  ['DATA_PROCESSED', 'Shipment expected'],
  ['SHIPMENT_SORTED', 'Sorted'],
  ['SHIPMENT_SORTED_AT_SUB_DEPOT', 'Sorted at sub-depot'],
  ['SHIPMENT_ACCEPTED_BY_DRIVER', 'On its way'],
  ['SHIPMENT_DELIVERED', 'Shipment successfully delivered'],
  ['SHIPMENT_DELIVERED_TO_NEIGHBOR', 'Shipment delivered at neighbour'],
  ['SHIPMENT_NOT_DELIVERED', 'Shipment was not delivered'],
  ['RETURN_SHIPMENT_TO_SENDER', 'Shipment has been returned to webshop'],
  ['EXCEPTION_SHIPMENT_CANCELLED_BY_SENDER', 'Shipment was cancelled by the sender'],
  ['EXCEPTION_SHIPMENT_CANCELLED_BY_TRUNKRS', 'Shipment was cancelled by Trunkrs'],
  ['EXCEPTION_SHIPMENT_NOT_ARRIVED', "Shipment hasn't arrived yet at the Trunkrs hub"],
  ['EXCEPTION_SHIPMENT_MISS_SORTED', 'Shipment ended up in the wrong region'],
  ['EXCEPTION_SHIPMENT_LOST', 'Shipment appears to be lost'],
  ['ADDRESS_CHANGE_REQUIRED', 'The shipment requires address change'],
  ['CHANGE_SHIPMENT_POST_PONED', 'Delivery postponed'],
  ['CHANGE_SHIPMENT_ADDRESS_CHANGED', 'Delivery address changed'],
  ['CHANGE_SHIPMENT_NEIGHBOUR_CHANGED', 'Neighbour for the delivery changed'],
  ['SHIPMENT_DELAYED_AFTER_SORTED', 'Shipment delayed after being sorted'],
  ['SHIPMENT_DELAYED_AFTER_SORTED_AT_SUB_DEPOT', 'Shipment delayed at the sub-depot after sorting'],
]);

/**
 * Why a parcel was not delivered (`reasonCode`), short for what the page says of each code. The stage is
 * left out where a driver tried the address: that is the failed attempt the state says.
 */
const REASONS: ReadonlyMap<string, { words: string; stage?: Stage }> = new Map([
  ['RECIPIENT_NOT_AT_HOME', { words: 'nobody was at home' }],
  ['BUSINESS_CLOSED', { words: 'the business address was closed' }],
  ['ADDRESS_NOT_FOUND', { words: 'the address could not be found' }],
  ['BAD_ADDRESS', { words: 'there is a problem with the address' }],
  ['DELIVER_ADDRESS_NOT_ACCESSIBLE', { words: 'the driver could not reach the address' }],
  ['MAX_FAILED_DELIVERY_ATTEMPT', { words: 'the last delivery attempt failed, the parcel goes back to the webshop' }],
  ['REFUSED_BY_CUSTOMER', { words: 'the parcel was refused', stage: 'exception' }],
  ['DELIVERY_DAMAGED', { words: 'the parcel is badly damaged', stage: 'exception' }],
  ['HEAVILY_DAMAGED', { words: 'the parcel is too heavily damaged', stage: 'exception' }],
  ['TOO_HEAVY', { words: 'the parcel is too heavy', stage: 'exception' }],
  ['TOO_LARGE', { words: 'the parcel is too large', stage: 'exception' }],
  ['PARCEL_MISSING', { words: 'the parcel is missing', stage: 'exception' }],
  ['SHIPMENT_MISSING', { words: 'the shipment is missing', stage: 'exception' }],
  // Nobody came to the door: the parcel waits at Trunkrs for the next delivery day.
  ['NOT_PLANNED', { words: "it couldn't be planned for the day", stage: 'in_transit' }],
  ['MISSED_CONNECTION', { words: "it couldn't be planned for the day because it was busy", stage: 'in_transit' }],
  ['SHIPMENT_DELAYED', { words: 'it was delayed because it was busy', stage: 'in_transit' }],
  ['NO_TIME_LEFT_IN_TIMESLOT', { words: 'the driver ran out of time', stage: 'in_transit' }],
  ['EXTREME_WEATHER_CONDITIONS', { words: 'extreme weather', stage: 'in_transit' }],
  ['DRIVER_INVOLVED_IN_ACCIDENT', { words: 'the driver had an accident', stage: 'in_transit' }],
  ['MIS_SORTED', { words: 'it ended up in the wrong region', stage: 'in_transit' }],
]);

const NOT_DELIVERED = 'SHIPMENT_NOT_DELIVERED';

/** A scan's code: the state, and with a colon the reason a parcel was not delivered. */
export const trunkrsCode = (state: string, reason: string): string => (reason && state === NOT_DELIVERED ? `${state}:${reason}` : state);

/** Whether a round meant to deliver the parcel and did not, with a visit to the address or without. */
export const isMissedRound = (code: string | undefined): boolean => /^(?:SHIPMENT_NOT_DELIVERED(?::|$)|SHIPMENT_DELAYED_AFTER_SORTED|EXCEPTION_SHIPMENT_MISS_SORTED$)/.test(code ?? '');

/** Whether a scan's state is a step of the way back to the shop, a hand-over there that failed included. */
export const isWayBack = (code: string): boolean => /^(?:EXCEPTION_)?RETURN_/.test(code) && code !== 'RETURN_ACCEPTED_BY_SENDER';

/** The words for a scan: the page's for its state, else the code's own, with the reason in brackets. */
export function trunkrsWords(code: string): string {
  const [state = '', reason = ''] = code.split(':');
  const spaced = state.replace(/^EXCEPTION_/, '').replace(/_/g, ' ').toLowerCase();
  const words = WORDS.get(state) ?? spaced.charAt(0).toUpperCase() + spaced.slice(1);
  const why = REASONS.get(reason)?.words ?? reason.replace(/_/g, ' ').toLowerCase();
  return why ? `${words} (${why})` : words;
}

/** The stage of a code: its reason's, else its state's. */
export function trunkrsMappedStage(code: string): Stage | undefined {
  const [state = '', reason = ''] = code.split(':');
  return REASONS.get(reason)?.stage ?? STATES.get(state);
}

/** A scan's stage: its code, else the shared wording rules, else nothing. A change to the delivery has none. */
export function trunkrsStage(code: string): ClassifiedWording | null {
  const mapped = trunkrsMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (CHANGES.has(code)) return null;
  const worded = classifyWording(trunkrsWords(code), 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? trunkrsMappedStage(code) : undefined),
  gaps: [...CHANGES].map(([code, note]) => ({ code, note })),
};
