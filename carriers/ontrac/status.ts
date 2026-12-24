import type { ClassifiedStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// The official portal's statusCodes.json (https://www.ontrac.com/wp-content/themes/ontrac/assets/data/statusCodes.json)
// describes both regional code sets.
// Its presentation TYPE can label pickup as Created and damage or handoff as Delivered.
// Classification follows the milestone description instead. NFRP is the handoff:
// the table and the page call it Delivered, but its description says the order
// went to another carrier, which the reply does not name. Like other carriers'
// handoffs, it is in transit.
// Some codes stay without a stage: their words name no milestone (a pickup or a change asked for), or
// contradict each other. RTNG is "Scheduled for return" and "was returned", UM "Returned" and "is being returned".
const stages: Record<string, ClassifiedStatus> = {};
function add(codes: string[], status: ClassifiedStatus['status'], stage: ClassifiedStatus['stage']) {
  for (const code of codes) stages[code] = { status, stage };
}
add(['XX', 'OVRC', 'AUTO', 'EXRL', 'INRL', 'OE', 'CUPT'], 'pending', 'registered');
add(['PKUP', 'PU', 'RL', 'ALPK'], 'in_transit', 'accepted');
add(['ARRD', 'ORIG', 'RCVD', 'OS', 'FCTF', 'SFCT', 'LOAD', 'NFRP', 'RMOH', 'RD', 'PS', 'SD', 'FWDG'], 'in_transit', 'in_transit');
add(['OFDL', 'OD'], 'out_for_delivery', 'out_for_delivery');
// Delays (by weather, a road closure, a mechanical issue, or unnamed) and misroutes: the code list
// files them as exceptions with the status in transit, and the parcel moves on with a new delivery date.
add(['LR', 'LM', 'LW', 'EXFT', 'DLAY', 'LLNH', 'LODK', 'LD', 'MBKD', 'RB', 'WTDL', 'BW', 'AN',
  'FTCF', 'FWED', 'MSST', 'MR', 'MS'], 'in_transit', 'in_transit');
// The address was corrected, by the shop after a failed round or by OnTrac, and the parcel goes on, so a failure no longer holds.
add(['CUDA', 'CA', 'MC'], 'in_transit', 'in_transit');
// Held at the local facility for the recipient, who collects it there.
add(['HP', 'AFPR'], 'out_for_delivery', 'ready_for_pickup');
add(['BCLD', 'UTLV', 'NH', 'ACSS', 'NDMI', 'RFDM', 'CO', 'HO', 'UG'], 'exception', 'failed_attempt');
add(['DN', 'DLVD', 'CL', 'DM', 'DW', 'OK', 'DD'], 'delivered', 'delivered');
add(['RETD', 'RETN', 'RS', 'EMAR', 'EMOH'], 'exception', 'returned');
// LC has LOST's words, HW and AI ONHD's. The shipper cancelled (CCLP) or had the parcel discarded (EMAD, EMOD), or it is damaged.
add(['LOST', 'LC', 'MSPK', 'UD', 'DC', 'DMRT', 'DWDD', 'ONHD', 'HW', 'AI', 'CCLP', 'EMAD', 'EMOD'], 'exception', 'exception');

/**
 * The codes whose day the tracking page doesn't call an arrival, as its script
 * (https://www.ontrac.com/wp-content/themes/ontrac/assets/js/ontrac-package-status.js) lists them, under the
 * page's label. The script has none for the damaged parcels, which the code list calls undeliverable.
 */
export const ONTRAC_NO_ARRIVAL: ReadonlySet<string> = new Set([
  // Held as of
  'HP', 'HW', 'AFPR', 'ONHD',
  // Return Pending
  'RTNG', 'CCLP', 'RFDM', 'WA', 'ER',
  // Returned
  'UM', 'CTRF', 'DR', 'CR', 'EMAR', 'EMOH', 'RETN', 'RETD', 'RS',
  // Undeliverable as of
  'EMAD', 'EMOD', 'LOST', 'LC', 'UD', 'MSPK', 'PUKT', 'PURU', 'DC', 'DMRT', 'DWDD',
  // Delivered
  'DN', 'DLVD', 'CL', 'DW', 'OK', 'FOTO', 'DD', 'NFRP',
]);

export function classifyOntracStatus(code: string): ClassifiedStatus | undefined {
  return stages[code];
}

/** What the map says about one scan: its event code, which alone stages it. */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? classifyOntracStatus(code)?.stage : undefined), gaps: [] };
