import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The statuses Fardar Express Domestic's tracking box shows, which carry no code. Only statuses
 * seen on the tracker are mapped; another falls to the shared wording rules.
 */
const STATUSES: ReadonlyMap<string, Stage> = new Map([
  ['delivered', 'delivered'],
]);

const key = (wording: string) => wording.toLocaleLowerCase('en-US').replace(/\s+/g, ' ').trim();

/** The stage the map gives a status, if it knows it. */
export function fardarMappedStage(wording: string): Stage | undefined {
  return STATUSES.get(key(wording));
}

/** A status's stage: the map, else the shared wording rules, else nothing. */
export function fardarStage(wording: string): ClassifiedWording | null {
  const mapped = fardarMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about one status, by its wording. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : fardarMappedStage(wording)),
  gaps: [],
};
