import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The updates of Hợp Nhất's tracker, in Vietnamese, each naming its office: received into an HNC office abroad,
 * moved out of one office to the next, received by an office, and handed to the recipient by name. The tracker
 * carries no codes. Only wording seen in replies is mapped; other wording falls to the shared rules.
 */
const WORDINGS: readonly (readonly [RegExp, Stage])[] = [
  // "Nhận vào HNC AU - Sydney (SYDNEY AUSTRALIA)": HNC's office abroad takes the parcel in.
  [/^nhận vào \S/u, 'accepted'],
  // "Đã chuyển ra khỏi Tổ vận hành Ecom (HO CHI MINH) tới BUU DIEN TP HO CHI MINH (HO CHI MINH)"
  [/^đã chuyển ra khỏi \S.* tới \S/u, 'in_transit'],
  // "Tổ vận hành Ecom (HO CHI MINH) đã nhận được"
  [/\S đã nhận được$/u, 'in_transit'],
  // "Đã chuyển tới ông(bà) … vào lúc 15:49:00": handed to the named recipient.
  [/^đã chuyển tới ông\(bà\) \S/u, 'delivered'],
];

/** The stage the map gives a wording, if it knows it. */
export function hopNhatMappedStage(wording: string): Stage | undefined {
  const key = normalizeStatusWording(wording);
  return WORDINGS.find(([pattern]) => pattern.test(key))?.[1];
}

/** A wording's stage from the map, else from the shared wording rules; wording neither knows stays without one. */
export function hopNhatStage(wording: string): ClassifiedWording | null {
  const mapped = hopNhatMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : hopNhatMappedStage(wording)),
  gaps: [],
};
