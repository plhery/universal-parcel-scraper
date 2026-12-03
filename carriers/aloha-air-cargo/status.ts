import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code: string; readonly stage?: string | null; readonly note?: string }

/**
 * A map of the Cargo-IMP status codes that the avantage theme's tracker words (`avantage.ts`), by code alone:
 * an entry without a stage is a status that keeps the stage before it.
 */
export function avantageStatusMap(entries: readonly Entry[]): CarrierStatusMap {
  const stages: ReadonlyMap<string, Stage> = new Map(entries.filter((entry) => entry.stage).map((entry) => [entry.code, entry.stage as Stage]));
  return {
    stage: (code) => (code ? stages.get(code) : undefined),
    gaps: entries.filter((entry) => !entry.stage).map((entry) => ({ code: entry.code, note: entry.note ?? '' })),
  };
}

export const statusMap: CarrierStatusMap = avantageStatusMap(statuses.entries);
