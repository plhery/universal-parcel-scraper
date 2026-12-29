import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

const WORDS = new Map<string, Stage>([
  ['delivered', 'delivered'], ['on courier vehicle for delivery', 'out_for_delivery'],
  // The delivering courier takes the import up after customs and the hand-over to it, and scans its bin at the depot.
  ['your parcel is in transit to delivery depot', 'in_transit'], ['picked up', 'in_transit'], ['cbin internal code only', 'in_transit'],
  ['handed over to final mile carrier.', 'in_transit'], ['customs cleared in nz', 'in_transit'],
  ['held for customs clearance', 'customs'],
  ['tracking number allocated & order ready', 'registered'],
  // The rural depot's scan of a parcel that takes a day longer.
  ['rzdel item is for a rural address. please allow an extra 24 hours for delivery', 'in_transit'],
  // The same depot's next scan, which says no more than that.
  ['scan activity', 'in_transit'],
]);
// "Delivered to <name>": the courier's note of who took the parcel. Handed to a carrier, left at a point or brought back
// to its sender, the recipient does not have it.
const DELIVERED_TO = /^delivered to (?!.*\b(?:agents?|carriers?|couriers?|parcels|depot|branch|warehouse|hub|facility|terminal|airport|airline|customs|partner|locker|store|shop|collection|delivery|point|post|sender|shipper|consignor|seller|merchant)\b)([\p{L}…][\p{L}\p{M}'’. -]{0,60})$/iu;
// A spot at the address, which is no one's name.
const SPOT = /^(?:(?:the|your) )?(?:letter ?box|mail ?box|(?:front |back |side )?door|door ?step|porch|garage|reception|front desk|mail ?room|safe place|address|recipient|neighbou?r)$/i;
/** Who took the parcel, by a delivery's wording, "Delivered to <name>", or the spot it was left at, "Delivered to letterbox". */
export function freightwaysGlobalReceiver(wording: string): { name: string; spot: string } {
  const taken = DELIVERED_TO.exec(wording.trim())?.[1]!.replace(/[\s.]+$/, '') ?? '';
  if (!SPOT.test(taken)) return { name: taken, spot: '' };
  return { name: '', spot: /\b(?:address|recipient)$/i.test(taken) ? '' : taken };
}
// The delivering courier's scan at the rural hand-over point, which opens with "Delivered.": the rural contractor brings the parcel days later.
const RURAL_HANDOVER = /^delivered\. this parcel has reached the rural\/non-urban hand-over point\b/;
const DATA = /^customs data (?:processed|received)\s*[–—-]\s*shipment on route to destination country$/;
export function freightwaysGlobalStage(_code: string | null, wording: string): Stage | undefined {
  const words = normalizeStatusWording(wording);
  return WORDS.get(words) ?? (RURAL_HANDOVER.test(words) ? 'in_transit' : DELIVERED_TO.test(words) ? 'delivered' : undefined);
}
export const statusMap: CarrierStatusMap = { stage: freightwaysGlobalStage, gaps: [],
  gapNote: (_code, wording) => DATA.test(wording) ? 'Customs data processing is administrative: the parcel keeps the stage of the scan before it.' : undefined };
