import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// The public tracking client's operation types. Its progress-bar default is
// DEPARTURE for unknown types, which is not enough evidence to stage a scan.
// SHOUTCAR is the order for a pickup ("下单成功"), LOAD_SCAN the sort at a hub or branch before the
// next one, TRANSPORT a city passed on the way ("快件途经…") and ADVANCE_DELIVERY the branch loading
// the round ("准备派送"). FLIGHT_DEPARTURE is a cross-border parcel's flight taking off ("航班起飞"), with its
// expected departure and landing in brackets. CLEAR is a hub's stock clearing that finds the parcel still there
// ("…转运场清仓滞留中"), held until its next departure, and ADVANCE_NOTICE the courier on the round phoning the
// recipient to settle the delivery ("快递员…已电话联系收货人确认派送事宜").
const CODES = new Map<string, Stage>([
  ['ORDER', 'registered'], ['HAS_BILLING', 'registered'], ['SHOUTCAR', 'registered'], ['GOT', 'accepted'], ['PU_PICKUP_SUCCESS', 'accepted'],
  ['LH_DEPART', 'in_transit'], ['LH_ARRIVE', 'in_transit'], ['ZH_ARRIVAL', 'in_transit'], ['ZH_DEPARTURE', 'in_transit'],
  ['DEPARTURE', 'in_transit'], ['ARRIVAL', 'in_transit'], ['LOAD_SCAN', 'in_transit'], ['TRANSPORT', 'in_transit'], ['CLEAR', 'in_transit'],
  ['COMPLETEEXPORTCLEAR', 'in_transit'], ['CC_IM_SUCCESS', 'in_transit'], ['FLIGHT_DEPARTURE', 'in_transit'],
  ['IMPORT_CLEARANCE', 'customs'], ['EXPORT_CLEARANCE', 'customs'], ['CUSTOMS_INSPECTION', 'customs'], ['ARRIVAL_CLEARANCE', 'customs'],
  ['SENT_SCAN', 'out_for_delivery'], ['ADVANCE_DELIVERY', 'out_for_delivery'], ['ADVANCE_NOTICE', 'out_for_delivery'], ['DRAWOUT', 'out_for_delivery'], ['DELIVER_STORE', 'out_for_delivery'],
  ['SIGN', 'delivered'], ['SIGNED', 'delivered'], ['STA_SIGN', 'delivered'], ['ALREADY_SIGN', 'delivered'], ['CONFIRM_SIGNED', 'delivered'],
  ['ALREADY_CANCELLED', 'exception'],
]);

// CROSSBORDERDELIVER is the cross-border line's row on a parcel Deppon carries to it: a state label, then the line's
// own words in brackets. "运输中" and "国内运输中" (in transit, in transit in the country) say the parcel moves
// whatever the brackets hold: the line's "Package Picked Up" there is its receipt of a parcel already on the way.
const CROSS_BORDER_TRANSIT = /^(?:国内)?运输中[,，]/u;

const mapped = (code: string, wording: string): Stage | undefined => CODES.get(code)
  ?? (code === 'CROSSBORDERDELIVER' && CROSS_BORDER_TRANSIT.test(wording.trim()) ? 'in_transit' : undefined);

export function depponStage(code: string, wording: string): ClassifiedWording | null {
  const stage = mapped(code, wording);
  if (stage) return { stage, source: 'carrier_map' };
  const classified = classifyWording(wording, 'in_transit');
  return classified.source === 'none' ? null : classified;
}

/**
 * Deppon's own sentences as universal providers relay them, without the operation type its tracker
 * gives: the order, the pickup into a branch, the hubs (转运场) and branches (经营分部) passed with
 * the next one named, the cities on the way, the round and the signature. Each names Deppon's own
 * steps, so it says nothing about other carriers' wording.
 */
const RELAYED: ReadonlyArray<readonly [RegExp, Stage]> = [
  [/^下单成功[，,]下单时间[：:]\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/u, 'registered'],
  [/^您的订单已被收件员揽收[，,]/u, 'accepted'],
  [/^离开[^，,]{1,40}[，,]下一部门[^，,]{1,40}[，,]预计到达下一部门时间/u, 'in_transit'],
  [/^到达[^，,]{1,40}(?:转运场|经营分部)(?:[，,]|$)/u, 'in_transit'],
  [/^快件途经[^，,]{1,20}$/u, 'in_transit'],
  [/^准备派送[，,]快递小哥正在网点理货装车[，,]准备派件/u, 'out_for_delivery'],
  [/^正常签收[，,]此件已由本人签收/u, 'delivered'],
];

/** The stage of one of Deppon's sentences as a provider relays it, or undefined. */
export function depponRelayedStage(wording: string): Stage | undefined {
  const value = wording.trim();
  return RELAYED.find(([pattern]) => pattern.test(value))?.[1];
}

export const statusMap: CarrierStatusMap = { stage: (code, wording) => code ? mapped(code, wording) : undefined, gaps: [] };
