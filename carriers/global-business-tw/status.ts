import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** The tracker's statuses, which carry no code. Only statuses seen on the tracker or in the firm's manual are mapped. */
const STATUSES: ReadonlyMap<string, Stage> = new Map([
  ['確認接單', 'registered'],
  ['待取件', 'registered'],
  ['物流士已取件', 'accepted'],
]);

const key = (wording: string) => wording.replace(/\s+/gu, '').trim();

/** The stage the map gives a status, if it knows it. */
export function globalBusinessStatusStage(wording: string): Stage | undefined {
  return STATUSES.get(key(wording));
}

/** A row's stage: the map, else the shared wording rules, else nothing. */
export function globalBusinessStage(wording: string): ClassifiedWording | null {
  const mapped = globalBusinessStatusStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about one status, by its wording. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => globalBusinessStatusStage(wording),
  gaps: [],
};
