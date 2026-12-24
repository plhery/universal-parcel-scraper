import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';

/** UPS's scans in the Chinese UPS's own tracking gives them, as the lines that hand it parcels copy them, without its codes. */
const CHINESE: ReadonlyMap<string, Stage> = new Map(([
  ['发件人已创建标签，但是 UPS 尚未收到包裹。', 'registered'],
  ['取件扫描', 'accepted'],
  // "Picked Up", which UPS writes between its scans of a parcel on its way too.
  ['已提取', 'in_transit'],
  ['出口扫描', 'in_transit'],
  ['抵达设施', 'in_transit'],
  ['离开设施', 'in_transit'],
  ['UPS 设施处理', 'in_transit'],
  ['您的包裹正在途中', 'in_transit'],
  ['已装上递送车辆', 'out_for_delivery'],
  ['准备今天递送', 'out_for_delivery'],
  ['已递送', 'delivered'],
] as const).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));

/** The stage UPS's own map gives a scan another carrier copies from it in Chinese, or undefined for any other wording. */
export const upsRelayedStage = (wording: string): Stage | undefined => CHINESE.get(normalizeStatusWording(wording));
