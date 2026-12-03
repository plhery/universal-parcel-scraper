import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * NETCO POST's statuses and scan notes are free Vietnamese text, without codes. The tracking page
 * colours a status by its words: thành công (successful) or delivered as a delivery, đang giao and
 * đang trên đường (being delivered, on the way) as moving, hủy, hoàn and fail (cancelled, returned,
 * failed) as a problem. The rules below follow those words, more finely; English text falls back
 * to the shared rules.
 */
const RULES: readonly (readonly [RegExp, Stage])[] = [
  [/không thành công|thất bại|\bfail/, 'failed_attempt'],
  [/chuyển hoàn|hoàn hàng|hoàn trả|trả hàng|đã hoàn|\breturn/, 'returned'],
  [/\bhủy|\bcancel/, 'exception'],
  // A pickup that succeeded is not a delivery.
  [/lấy hàng thành công|nhận hàng thành công|tiếp nhận|đã lấy hàng|picked up/, 'accepted'],
  [/(?:giao|phát)(?: hàng)? thành công|đã giao hàng|đã phát hàng|^(?:đã )?(?:hoàn thành|thành công)$|\bdelivered\b/, 'delivered'],
  [/đang giao|đang phát|out for delivery/, 'out_for_delivery'],
  [/đang trên đường|vận chuyển|trung chuyển|nhập kho|xuất kho|đến bưu cục|rời bưu cục|in transit/, 'in_transit'],
];

export function netcoPostStage(wording: string): ClassifiedWording | null {
  const value = wording.normalize('NFC').toLocaleLowerCase('vi-VN');
  for (const [pattern, stage] of RULES) if (pattern.test(value)) return { stage, source: 'carrier_map' };
  const classified = classifyWording(wording, 'in_transit');
  return classified.source === 'none' ? null : classified;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : netcoPostStage(wording)?.stage),
  gaps: [],
};
