/**
 * A LinkL tenant's status map, apart from the request and reader so the catalog's status maps load it in the browser.
 */
import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

export interface LinklEntry {
  readonly code: string;
  readonly stage: string;
}

/**
 * A tenant's map from its `statuses.json`: the state codes the tracking page's script names, such as 200 delivered and
 * 230 exception, for a waybill and for a row. Other rows take the shared wording rules.
 */
export function linklStatusMap(entries: readonly LinklEntry[]): CarrierStatusMap {
  const coded: ReadonlyMap<string, Stage> = new Map(entries.map((entry) => [entry.code, entry.stage as Stage]));
  return { stage: (code) => (code ? coded.get(code) : undefined), gaps: [] };
}
