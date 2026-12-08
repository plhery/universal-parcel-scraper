import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The tracker's wording: the sentence the page writes under each of its four steps, and a row's step (`kind`) and
 * delivery status (`kind2`) as the tracker answers them. Only wording seen on the page or in its answers is mapped.
 */
const STATUSES: ReadonlyMap<string, Stage> = new Map([
  ['주문이 정상적으로 접수되었습니다.', 'registered'],
  ['기사가 배차되어 상차중입니다.', 'accepted'],
  ['고객님께 배송중입니다.', 'out_for_delivery'],
  ['고객님께 배송이 완료 되었습니다.', 'delivered'],
  ['주문접수', 'registered'],
  ['배송 준비중', 'registered'],
  ['배송 상차중', 'accepted'],
  ['직원 배송중', 'out_for_delivery'],
  ['배송완료', 'delivered'],
  ['배송/설치 완료', 'delivered'],
]);

const key = (wording: string) => wording.replace(/\s+/gu, ' ').trim();

/** The stage the map gives a wording, if it knows it. */
export function gkGlobalStatusStage(wording: string): Stage | undefined {
  return STATUSES.get(key(wording));
}

/** A row's stage: its step by the map, else its delivery status, else the shared rules on both, else nothing. */
export function gkGlobalRowStage(step: string, state: string, description: string): ClassifiedWording | null {
  const mapped = gkGlobalStatusStage(step) ?? gkGlobalStatusStage(state);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/**
 * What the map says about one status, by its wording. A row the adapter writes as "step - status" is read by its
 * step, then by its status.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => {
    const whole = gkGlobalStatusStage(wording);
    if (whole) return whole;
    const parts = wording.split(' - ');
    return parts.length === 2 ? gkGlobalStatusStage(parts[0]!) ?? gkGlobalStatusStage(parts[1]!) : undefined;
  },
  gaps: [],
};
