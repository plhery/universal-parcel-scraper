import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Pickup Mtaani's package states, as its tracking page groups them into its steps. The page words
 * a state by the parcel's service: a parcel for a pickup point (`agent`, `shelf`) is ready for
 * collection when `delivered` and done when `collected`; a door-to-door parcel is delivered at
 * either; a parcel for another courier (`courier`, `errand`) is handed over when `delivered`.
 */
export type PickupMtaaniService = 'point' | 'courier' | 'door';

/** The wording the page gives a state, and its stage, for each service. */
type Wording = readonly [string, Stage | undefined];

const SAME = (wording: string, stage: Stage | undefined): Record<PickupMtaaniService, Wording> =>
  ({ point: [wording, stage], courier: [wording, stage], door: [wording, stage] });

const STATES: ReadonlyMap<string, Record<PickupMtaaniService, Wording>> = new Map([
  // Booked by the seller, before Pickup Mtaani has the parcel: the page's "Order submitted".
  ...['request', 'pending_transit', 'pending-shelf-agent', 'pending-stock-agent', 'pending-shelf-doorstep', 'pending-stock-doorstep',
    'pending-shelf-errand', 'pending-stock-errand'].map((state) => [state, SAME('Order submitted', 'registered')] as const),
  // Dropped off at an agent or collected from the seller: the page's "Order received".
  ...['assigned', 'booked', 'early_collection', 'picked-from-seller'].map((state) => [state, SAME('Order received', 'accepted')] as const),
  ...['on-transit', 'on_transit'].map((state) => [state, SAME('In transit', 'in_transit')] as const),
  ...['dropped', 'recieved-warehouse', 'received-warehouse', 'assigned-warehouse'].map((state) => [state, SAME('At sorting hub', 'in_transit')] as const),
  ['warehouse-transit', { point: ['On the way to pickup point', 'in_transit'], courier: ['On the way to courier', 'in_transit'],
    door: ['Out for delivery', 'out_for_delivery'] }],
  ['delivered', { point: ['Ready for collection', 'ready_for_pickup'], courier: ['Handed to courier', 'in_transit'], door: ['Delivered', 'delivered'] }],
  ['collected', { point: ['Collected', 'delivered'], courier: ['Delivered', 'delivered'], door: ['Delivered', 'delivered'] }],
  // The seller's payment for the delivery, which moves nothing.
  ['paid', SAME('Delivery paid', undefined)],
  ['rejected', SAME('Delivery issue', 'exception')],
  ['return', SAME('Package returned', 'returned')],
  ['return_request', SAME('Return requested', undefined)],
  // On its way back, until the seller collects it.
  ['return_transit', SAME('Return in transit', 'exception')],
  ...['return_dropped', 'return_received', 'return_assigned'].map((state) => [state, SAME('Return at sorting hub', 'exception')] as const),
  ['return_delivered', SAME('Return ready for collection', 'exception')],
  ['return_collected', SAME('Return collected', 'returned')],
  ['in_transit_to_external_provider', SAME('On the way to delivery partner', 'in_transit')],
  ['with_external_provider', SAME('With delivery partner', 'in_transit')],
]);

/** Whether a state is the parcel's way back to its seller, which ends when the seller collects it. */
export function isMtaaniReturning(state: string): boolean {
  return /^return_(?:transit|dropped|received|assigned|delivered)$/.test(state);
}

/** The page's wording for a state and the stage it gives, or undefined for a state the page does not know. */
export function pickupMtaaniState(state: string, service: PickupMtaaniService): { wording: string; stage?: Stage } | undefined {
  const known = STATES.get(state);
  if (!known) return undefined;
  const [wording, stage] = known[service];
  return stage ? { wording, stage } : { wording };
}

/** The stage of a state, by the wording that names the service when the state's stage depends on it. */
function stageOf(code: string | null, wording: string): Stage | undefined {
  const known = code ? STATES.get(code) : undefined;
  if (!known) return undefined;
  const key = normalizeStatusWording(wording);
  return Object.values(known).find(([named]) => normalizeStatusWording(named) === key)?.[1];
}

export const statusMap: CarrierStatusMap = {
  stage: stageOf,
  gaps: [
    { code: 'paid', wording: normalizeStatusWording('Delivery paid'), note: "The seller's payment for the delivery, which moves nothing." },
    { code: 'return_request', wording: normalizeStatusWording('Return requested'), note: 'A return asked for, before the parcel turns back.' },
  ],
};
