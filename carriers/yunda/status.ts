import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

// The current consumer site's status labels and its published sample history.
const STATUSES: Record<string, ClassifiedStatus & { wording: string }> = {
  '已揽件': { status: 'in_transit', stage: 'accepted', wording: 'Picked up' },
  '运输中': { status: 'in_transit', stage: 'in_transit', wording: 'In transit' },
  '派送中': { status: 'in_transit', stage: 'out_for_delivery', wording: 'Out for delivery' },
  '待取件': { status: 'in_transit', stage: 'ready_for_pickup', wording: 'Ready for pickup' },
  '已签收': { status: 'delivered', stage: 'delivered', wording: 'Delivered' },
  // The parcel sent back and signed for. The station's sentence under it is a collection's, by the code, as under any.
  '退回签收': { status: 'exception', stage: 'returned', wording: 'Returned to the sender' },
  // Yunda's label for a parcel its network flags as abnormal, here after days without a scan: the parcel is held up.
  '物流异常提醒': { status: 'exception', stage: 'exception', wording: 'Logistics exception notice' },
};

export const yundaStatus = (label: string) => Object.hasOwn(STATUSES, label.trim()) ? STATUSES[label.trim()]! : null;

// The sentence under a move, `运输中`, after the city in 【】: "【示例市】已到达 示例分拨交付中心（…）", "【示例市】已离开
// 示例公司[90000-001]；发往 示例分拨交付中心。因运输距离较远，…", and between two of them "正在示例途运输中，车辆临近【示例市】，
// 距离下一站 【示例分拨交付中心】 约【12】公里".
const SITE = String.raw`([^；;，,。!！?？:：（()）【】[\]]{2,60})(?:\[[\d-]+\])?`;
const ARRIVED = new RegExp(String.raw`^(?:【[^】]*】)?\s*已到达\s*${SITE}`, 'u');
const LEFT = new RegExp(String.raw`^(?:【[^】]*】)?\s*已离开\s*${SITE}(?:\s*[；;，,]\s*发往\s*${SITE})?`, 'u');
const UNDERWAY = /^正在[^，,。【】]{0,20}运输中\s*[，,]\s*车辆临近\s*【([^】]{1,60})】\s*[，,]\s*距离下一站\s*【([^】]{1,60})】\s*约\s*【(\d{1,5}(?:\.\d+)?)】\s*公里/u;
// A sorting center's name; a branch is a company's or an office's.
const SORTING_CENTER = /(?:分拨|转运|中转|集散)(?:交付)?中心$/u;

/** What the sentence under a move says happened, in the words every language of the app has, with the sites it names; undefined for one of another form. */
export function yundaMove(label: string, sentence: string): string | undefined {
  if (label.trim() !== '运输中') return undefined;
  const at = ARRIVED.exec(sentence)?.[1]?.trim();
  if (at) return `${SORTING_CENTER.test(at) ? 'Arrived at a sorting center' : 'Arrived at a carrier facility'} (${at})`;
  const [, from, next] = LEFT.exec(sentence) ?? [];
  if (from) return `${SORTING_CENTER.test(from.trim()) ? 'Left the sorting center' : 'Left a carrier facility'}${next ? ` for ${next.trim()}` : ''}`;
  const [, near, towards, distance] = UNDERWAY.exec(sentence) ?? [];
  return near ? `On the way near ${near.trim()}, about ${distance} km from ${towards!.trim()}` : undefined;
}

/** The wording the parser gives a scan on the way back to the sender, which says the leg itself. */
const RETURN_LEG = new Map<string, Stage>([
  ['returned to the sender', 'returned'],
  ['out for delivery back to the sender', 'exception'],
  ['ready for pickup on its way back', 'exception'],
]);

/** What the map says about one scan: its Chinese label, kept as its code, and the wording of a return leg. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? RETURN_LEG.get(wording) ?? yundaStatus(code)?.stage : undefined),
  gaps: [],
};
