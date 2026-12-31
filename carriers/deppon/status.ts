import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// The public tracking client's operation types. Its progress-bar default is
// DEPARTURE for unknown types, which is not enough evidence to stage a scan.
// SHOUTCAR is the order for a pickup ("下单成功"), LOAD_SCAN the sort at a hub or branch before the
// next one, TRANSPORT a city passed on the way ("快件途经…") and ADVANCE_DELIVERY the branch loading
// the round ("准备派送"). FLIGHT_DEPARTURE is a cross-border parcel's flight taking off ("航班起飞"), with its
// expected departure and landing in brackets. CLEAR is a hub's stock clearing that finds the parcel still there
// ("…转运场清仓滞留中"), held until its next departure, and ADVANCE_NOTICE the courier on the round phoning the
// recipient to settle the delivery ("快递员…已电话联系收货人确认派送事宜"). MANAGER_ASSIGN hands the parcel to the courier who delivers it that day
// ("快件交给…，今日将为您派送"), hours before the round's own SENT_SCAN. APPT_REDELIVER is a redelivery booked for the day
// it names ("预计…为您派送，如有疑问可联系派送部门电话"): the parcel waits for that round. LDP_TRACK_DELIVER is the cross-border
// line's partner abroad on its round ("派送,【Parcel is out for delivery 外出派送】"). LDP is the parcel handed to an outside
// partner ("快递已外发") and TMS_CANCEL_SUCCESS a departure whose lorry was changed, in the departure's own words.
const CODES = new Map<string, Stage>([
  ['ORDER', 'registered'], ['HAS_BILLING', 'registered'], ['SHOUTCAR', 'registered'], ['GOT', 'accepted'], ['PU_PICKUP_SUCCESS', 'accepted'],
  ['LH_DEPART', 'in_transit'], ['LH_ARRIVE', 'in_transit'], ['ZH_ARRIVAL', 'in_transit'], ['ZH_DEPARTURE', 'in_transit'],
  ['DEPARTURE', 'in_transit'], ['ARRIVAL', 'in_transit'], ['LOAD_SCAN', 'in_transit'], ['TRANSPORT', 'in_transit'], ['CLEAR', 'in_transit'],
  ['COMPLETEEXPORTCLEAR', 'in_transit'], ['CC_IM_SUCCESS', 'in_transit'], ['FLIGHT_DEPARTURE', 'in_transit'], ['APPT_REDELIVER', 'in_transit'],
  ['LDP', 'in_transit'], ['TMS_CANCEL_SUCCESS', 'in_transit'],
  ['CC_IM_IN_PROGRESS', 'customs'], ['IMPORT_CLEARANCE', 'customs'], ['EXPORT_CLEARANCE', 'customs'], ['CUSTOMS_INSPECTION', 'customs'], ['ARRIVAL_CLEARANCE', 'customs'],
  ['SENT_SCAN', 'out_for_delivery'], ['MANAGER_ASSIGN', 'out_for_delivery'], ['ADVANCE_DELIVERY', 'out_for_delivery'], ['ADVANCE_NOTICE', 'out_for_delivery'], ['DRAWOUT', 'out_for_delivery'], ['DELIVER_STORE', 'out_for_delivery'], ['LDP_TRACK_DELIVER', 'out_for_delivery'],
  ['SIGN', 'delivered'], ['SIGNED', 'delivered'], ['STA_SIGN', 'delivered'], ['ALREADY_SIGN', 'delivered'], ['CONFIRM_SIGNED', 'delivered'],
  // The sender's signature for a parcel that came back, in the words of the recipient's.
  ['BACK_SIGNED', 'returned'],
  ['ALREADY_CANCELLED', 'exception'], ['ORDER_CANCEL', 'exception'],
]);

// CROSSBORDERDELIVER is the cross-border line's row on a parcel Deppon carries to it: a state label, then the line's
// own words in brackets. "运输中", "国内运输中", "目的区域运输中" and "目的地运输中" (in transit, in the country, in the
// destination area, at the destination) say the parcel moves whatever the brackets hold: the line's "Package Picked Up"
// there is its receipt of a parcel already on the way, and its partner's pickup after the import release a hand-over on
// the way.
const CROSS_BORDER_TRANSIT = /^(?:国内|目的区域|目的地)?运输中[,，]/u;

// IMPORT_CLEARANCE also carries the release ("进口清关放行", cleared and on to the sorting centre), which ends customs.
const IMPORT_RELEASE = /^进口清关放行(?:[,，]|$)/u;

// FLIGHT_ARRIVAL is a cross-border parcel's flight landing. Landing at the destination "pending clearance" (清关中) starts
// the import clearance; another landing is a step on the way.
const PENDING_CLEARANCE = /清关中|pending clearance/iu;

// ERROR is a round that ends without a delivery. One put off to a time agreed with the recipient
// ("已与客户预约，更改收派时间：…") is no attempt at the door: the parcel waits for the new round.
// The other rounds it ends name their reason before the courier: refused, nobody reached by phone, an address closed at
// weekends or on holidays, a recipient who wants the shipment's parcels together, or one who will say when to deliver.
const ROUND_ENDS: ReadonlyArray<readonly [RegExp, Stage]> = [
  [/^已与客户预约[,，]更改收派时间/u, 'in_transit'],
  [/^客户要求快件到齐后再派送/u, 'in_transit'],
  [/^等客户通知送货/u, 'in_transit'],
  [/^暂未联系上客户/u, 'failed_attempt'],
  [/^客户地址周末或节假日停止(?:办公|营业)/u, 'failed_attempt'],
  [/^收方客户拒收/u, 'exception'],
];

// OPERATETRACK is a branch's own notice: the parcel sent on to the branch that now serves the address, or sent back
// under a new waybill ("此单换新单号退回新网点中…新单号为：…"), also after a signature: this one ends there, before the
// sender has the parcel.
const NEW_WAYBILL_BACK = /^此单换新单号退回/u;
const BRANCH_NOTICES: ReadonlyArray<readonly [RegExp, Stage]> = [
  [/^此单转寄/u, 'in_transit'],
  [NEW_WAYBILL_BACK, 'exception'],
];

/** Whether a scan says that the parcel goes back to its sender under a new waybill, which no shared wording reads. */
export const goesBackRenumbered = (code: string, wording: string): boolean => code === 'OPERATETRACK' && NEW_WAYBILL_BACK.test(wording.trim());

// FAILED is a parcel its recipient refused at the door and Deppon says it sends back ("客户拒签，货物退回中"), also beside a
// branch's notice of the same second that the parcel is sent on (此单转寄): the scans after it are the way back.
const REFUSED: ReadonlyArray<readonly [RegExp, Stage]> = [[/^客户拒签/u, 'exception']];
const SENT_BACK = /^客户拒签[，,]货物退回中/u;

/** Whether a scan starts the way back to the sender, by its operation type, or by its words where a provider keeps no type. */
export const startsDepponReturn = (code: string | null | undefined, wording: string): boolean =>
  (!code || code === 'FAILED') && SENT_BACK.test(wording.trim());

// LDP_TRACK_DELIVER also carries the end of the partner's round without a delivery ("派送,【Delivery attempt was
// unsuccessful 派送失败】…").
const PARTNER_ATTEMPT = /派送失败|delivery attempt was unsuccessful/iu;

function mapped(code: string, wording: string): Stage | undefined {
  const value = wording.trim();
  if (code === 'LDP_TRACK_DELIVER' && PARTNER_ATTEMPT.test(value)) return 'failed_attempt';
  if (code === 'IMPORT_CLEARANCE' && IMPORT_RELEASE.test(value)) return 'in_transit';
  const worded = code === 'ERROR' ? ROUND_ENDS : code === 'OPERATETRACK' ? BRANCH_NOTICES : code === 'FAILED' ? REFUSED : undefined;
  if (worded) return worded.find(([pattern]) => pattern.test(value))?.[1];
  if (code === 'FLIGHT_ARRIVAL') return PENDING_CLEARANCE.test(value) ? 'customs' : 'in_transit';
  return CODES.get(code) ?? (code === 'CROSSBORDERDELIVER' && CROSS_BORDER_TRANSIT.test(value) ? 'in_transit' : undefined);
}

export function depponStage(code: string, wording: string): ClassifiedWording | null {
  const stage = mapped(code, wording);
  if (stage) return { stage, source: 'carrier_map' };
  const classified = classifyWording(wording, 'in_transit');
  return classified.source === 'none' ? null : classified;
}

/**
 * Deppon's own sentences as universal providers relay them, without the operation type its tracker
 * gives: the order, the pickup into a branch, the hubs (转运场) and branches (经营分部) passed or about
 * to send the parcel on with the next one named, a hub's security check (已安检), the cities on the way,
 * the round, the courier's call before the delivery and the signature. Each names Deppon's own steps,
 * so it says nothing about other carriers' wording.
 */
const RELAYED: ReadonlyArray<readonly [RegExp, Stage]> = [
  [/^下单成功[，,]下单时间[：:]\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/u, 'registered'],
  [/^您的订单已被收件员揽收[，,]/u, 'accepted'],
  [/^离开[^，,]{1,40}[，,]下一部门[^，,]{1,40}[，,]预计到达下一部门时间/u, 'in_transit'],
  [/^到达[^，,]{1,40}(?:转运场|经营分部)(?:[，,]|$)/u, 'in_transit'],
  [/^(?:你|您)的(?:订单|快件)在[^，,]{1,40}(?:转运场|经营分部)准备发往[^，,]{1,40}(?:转运场|经营分部)$/u, 'in_transit'],
  [/^(?:你|您)的(?:订单|快件)在[^，,]{1,40}转运场已安检$/u, 'in_transit'],
  [/^快件途经[^，,]{1,20}$/u, 'in_transit'],
  [/^准备派送[，,]快递小哥正在网点理货装车[，,]准备派件/u, 'out_for_delivery'],
  // The courier on the round phoning the recipient (ADVANCE_NOTICE), the courier's number and name before the words.
  [/^快递员[^，,。]{1,40}已电话联系收货人确认派送事宜/u, 'out_for_delivery'],
  // The signature (SIGN), by the recipient or, with their consent, at a place they chose, such as their door.
  [/^正常签收[，,](?:此件已由本人签收|经收货人同意[，,]此件放置在)/u, 'delivered'],
];

/** The stage of one of Deppon's sentences as a provider relays it, or undefined. */
export function depponRelayedStage(wording: string): Stage | undefined {
  const value = wording.trim();
  return RELAYED.find(([pattern]) => pattern.test(value))?.[1];
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => code ? mapped(code, wording) : undefined,
  // The automatic call that tells the recipient of a delivery to come, and whether it got through ("通知客户,电话通知…通知失败").
  gaps: [{ code: 'NOTIFY_PRE', note: 'Deppon telling the recipient of the coming delivery by an automatic call, reached or not: no movement and no attempt at the door, so the parcel keeps the stage of the scan before it.' }],
  returnTrip: "Once a refused parcel is sent back, Deppon words the hubs, the round and the signature on the way to the sender as on any trip.",
  startsReturn: startsDepponReturn,
  // The sender's signature has the words of the recipient's, and a copy keeps no type to tell them apart: with no hub or
  // branch passed since the refusal, a round and a signature are the recipient's.
  endsReturn: ({ wording }, since) => ['out_for_delivery', 'delivered'].includes(depponRelayedStage(wording) ?? '')
    && !since.some((scan) => depponRelayedStage(scan.wording) === 'in_transit'),
};
