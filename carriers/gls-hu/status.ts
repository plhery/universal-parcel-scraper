import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * GLS Online, each national network's own tracker (`online.gls-hungary.com` and its kin): one
 * anonymous page lists every scan of a national parcel, with its wall clock, GLS's two-digit
 * status code, the depot and the delivery window, in the network's language. Its codes are the
 * same in every network, so they stage the scans. Those with no scan quoted beside them read by
 * their meaning in GLS's own list, the MyGLS API's "GLS Status Codes".
 */
export const STAGES: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  // The sender's parcel data received ("Customer data received").
  ['51', 'registered'],
  // Its cash-on-delivery data, received with it ("Ügyfeles utánvét adat fogadva").
  ['52', 'registered'],
  // GLS collecting the parcel from its sender ("Parcel picked up").
  ['86', 'accepted'],
  // The arrival at a hub, routed and weighed ("APL registration"), and at the delivering depot.
  ['01', 'in_transit'],
  ['03', 'in_transit'],
  // A depot the parcel passes through on its way, after the pickup and before the hub's registration ("Depó tranzit").
  ['53', 'in_transit'],
  // The parcel on the delivery list, with the round's window ("Delivery list").
  ['04', 'out_for_delivery'],
  ['05', 'delivered'],
  // The parcel left at a ParcelShop for its recipient ("Delivery to ParcelShop"), or by the driver in a parcel locker
  // ("CsomagAutomatában elhelyezve", "Balikomat doručenie") after the round began, before its collection reads 05.
  ['55', 'ready_for_pickup'],
  ['54', 'ready_for_pickup'],
  // Kept in the parcel centre or the ParcelShop for the recipient, who collects it there.
  ['08', 'ready_for_pickup'],
  ['56', 'ready_for_pickup'],
  // GLS's own handling: centres, sorting errors, misroutes, parcels kept for another day or sent on to another address.
  ...['02', '06', '07', '09', '10', '13', '21', '22', '25', '26', '27', '41', '47', '64', '65', '76', '80'].map((code) => [code, 'in_transit'] as const),
  // A round that did not deliver, by its reason: absent, closed, no cash, no time, an address that lacks something.
  ...['11', '12', '14', '15', '16', '17', '18', '19', '20', '33', '34', '36', '38', '68'].map((code) => [code, 'failed_attempt'] as const),
  // On its way back to its sender (23, 40), whom no code says it reached; refused as not ordered; disposed of, seized,
  // damaged, not found or under investigation; excluded from GLS's terms; incomplete; left too long in the ParcelShop.
  ...['23', '28', '29', '30', '31', '35', '40', '42', '43', '44', '57', '69', '75', '403'].map((code) => [code, 'exception'] as const),
  ...['60', '61', '62', '66', '67', '70', '71', '72', '73', '74'].map((code) => [code, 'customs'] as const),
  // The data of a collection order.
  ['83', 'registered'],
  ['92', 'delivered'],
]);

// Notices that are no movement, so the parcel keeps the stage it had: the label for a collection printed and handed to
// the courier ("P&S/P&R label printed", "… received by courier"), the collection's driver finding nothing to take
// ("No parcel for pick-up"), and the driver choosing another delivery ("Alternative delivery"), whose place the next
// scan names, as a ParcelShop.
export const NOTICES: ReadonlyMap<string, string> = new Map<string, string>([
  ['84', "GLS's label for a collection, printed: the order for a pickup, not a movement, so the parcel keeps the stage it had."],
  ['85', "GLS's label for a collection, handed to the courier: the order for a pickup, not a movement, so the parcel keeps the stage it had."],
  ['87', "No parcel for a collection's driver to take: the pickup is called off, not a movement, so the parcel keeps the stage it had."],
  ...['88', '89', '90', '91'].map((code) => [code, 'A collection that did not happen or was called off, not a movement, so the parcel keeps the stage it had.'] as const),
  ...['24', '32', '37', '46'].map((code) => [code, 'A delivery option, day or address changed, not a movement, so the parcel keeps the stage it had.'] as const),
  ...['93', '99'].map((code) => [code, 'A signature confirmed or an email sent to the recipient, not a movement, so the parcel keeps the stage it had.'] as const),
  ...['401', '402', '404', '420'].map((code) => [code, 'A parcel locker that cannot take the parcel, whose next scan names where it goes instead: the parcel keeps the stage it had.'] as const),
  ['58', 'The driver choosing another delivery, whose place the next scan names, as a ParcelShop: the parcel keeps the stage it had.'],
]);
// A parcel placed in a GLS locker ("Placed in GLS Locker", "Uloženo do Parcel Boxu"): by its sender before GLS moved it,
// by GLS for its recipient after.
export const LOCKER = '97';
const LOCKER_NOTE = 'A parcel placed in a GLS locker: by its sender before any movement of GLS, which the adapter reads as the '
  + 'acceptance, and by GLS for its recipient after, which it reads as ready for pickup.';

/** What the national networks' map says about one GLS Online scan: its code stages it. */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? STAGES.get(code) : undefined),
  gaps: [...NOTICES].map(([code, note]) => ({ code, note })),
  gapNote: (code) => (code === LOCKER ? LOCKER_NOTE : undefined),
};
