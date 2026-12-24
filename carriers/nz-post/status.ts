import type { ClassifiedStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** "Returned to origin", which NZ Post explains as "The item will be returned to sender": the way back starts. */
export const RETURNED_TO_ORIGIN = '6043';

/** "Delayed": the longer description can tell why. */
export const DELAYED = '40';

// EDIFACT groups used by the official consumer tracking client. Pickup requests
// are pre-advice; they do not establish that NZ Post has collected the parcel.
const CODES: Record<string, ClassifiedStatus> = {
  '997': { status: 'pending', stage: 'registered' },
  '205': { status: 'pending', stage: 'registered' },
  '206': { status: 'pending', stage: 'registered' },
  '13': { status: 'in_transit', stage: 'accepted' },
  '8': { status: 'in_transit', stage: 'in_transit' },
  '58': { status: 'in_transit', stage: 'in_transit' },
  [DELAYED]: { status: 'in_transit', stage: 'in_transit' },
  [RETURNED_TO_ORIGIN]: { status: 'exception', stage: 'exception' },
  // An item for abroad picked up from its sender.
  '6022': { status: 'in_transit', stage: 'accepted' },
};
const DELIVERED = new Set(['22', '5022', '6033', '5207', '4014']);
const DELIVERY = new Set(['5322', '32', '35', '5045', '5323', '6032', '6035']);
const ATTEMPTED = new Set(['42', '50', '51', '52', '53', '62', '63', '5021', '5312', '5313',
  '5314', '5315', '5316', '5317', '5318', '5319', '5320', '4003', '6019', '6048']);
const COLLECTION = new Set(['141', '6003', '5351', '99', '1099', '2099', '580']);
// International mail codes. A release from the border agency resumes transit;
// 144 hands a carded parcel over before it is ready for collection.
const REGISTERED = new Set(['5303', '6908']);
// 5214 is another code for the international arrival 591 records; 5341 leaves the parcel at its depot for the courier's run.
const MOVEMENT = new Set(['142', '144', '591', '595', '5002', '5007', '5015', '5017', '5020', '5023', '5041', '5042',
  '5064', '5199', '5213', '5214', '5280', '5282', '5283', '5284', '5285', '5292', '5360', '6025', '6028', '6049',
  // An item for abroad at the outbound depot, and its flight being planned there.
  '6057', '6058',
  // The connecting flight of a transit airport.
  '6070',
  // On its way between two depots, before the round.
  '5324', '5361',
  '5341', '6054', '6063', '6068', '6069', '6071']);
// The border agency's hold, the item presented to it after its arrival, the Ministry of Health's
// Medsafe assessment of medicines it holds at the border, and the item presented for assessment there.
const BORDER = new Set(['5016', '5019', '5208', '5188', '5186',
  // By the tracking page's own labels: presented for assessment, held for clearance, an import entry NZ Customs or
  // the Ministry for Primary Industries requires, and import duty and tax assessed, then payable.
  '587', '5187', '6008', '585', '6059', '589', '6027', '81', '6060', '596', '597', '6061', '5192', '5370']);
// Border clearance pending, which NZ Post notes hours before an item from abroad reaches the office of
// exchange: the item is still on its way, and its presentation to the border agency (5208) follows the arrival.
const PENDING_CLEARANCE = '5057';

export function classifyNzPostStatus(code: string): ClassifiedStatus | undefined {
  if (Object.hasOwn(CODES, code)) return CODES[code];
  if (DELIVERED.has(code)) return { status: 'delivered', stage: 'delivered' };
  if (DELIVERY.has(code)) return { status: 'out_for_delivery', stage: 'out_for_delivery' };
  if (ATTEMPTED.has(code)) return { status: 'exception', stage: 'failed_attempt' };
  if (COLLECTION.has(code)) return { status: 'in_transit', stage: 'ready_for_pickup' };
  if (REGISTERED.has(code)) return { status: 'pending', stage: 'registered' };
  if (code === '5000') return { status: 'in_transit', stage: 'accepted' };
  if (MOVEMENT.has(code) || code === PENDING_CLEARANCE) return { status: 'in_transit', stage: 'in_transit' };
  if (BORDER.has(code)) return { status: 'in_transit', stage: 'customs' };
  return undefined;
}

/** What the map says about one scan: its EDIFACT code, which alone stages it. */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? classifyNzPostStatus(code)?.stage : undefined),
  gaps: [{
    code: '203',
    note: "The receiver's authority to leave the parcel without a signature, a notice and no scan: it keeps the stage of the scan before it.",
  }],
};
