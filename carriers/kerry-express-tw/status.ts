import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Status names Kerry TJ's tracker showed in archived lookups. KE's tracker reads Kerry TJ's records and shows a
 * row's name alone, without a code, so names this map does not hold go to the shared wording rules.
 */
const NAMES: ReadonlyMap<string, Stage> = new Map([
  ['貨件完成送達', 'delivered'],
  ['配達,已完成簽收', 'delivered'],
]);

/** A status name with its commas made half-width, as the map holds it. */
export function keStatusName(name: string): string {
  return name.replace(/，/gu, ',');
}

/** The stage the map gives a status name. */
export function keMappedStage(name: string): Stage | undefined {
  return NAMES.get(keStatusName(name));
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? keMappedStage(code) : undefined),
  gaps: [],
};
