import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The trace names each history row by its three-letter Cargo-IMP code, the codes its milestone
// diagram draws, and words it in the row's message; the map reads the code.
const ENTRIES: ReadonlyMap<string, { wording: string; stage: Stage | null }> = new Map(statuses.entries
  .map((entry) => [entry.code, { wording: entry.wording, stage: entry.stage as Stage | null }]));

export const tracePortalStage = (code: string): Stage | undefined => ENTRIES.get(code)?.stage ?? undefined;
export const tracePortalWording = (code: string): string | undefined => ENTRIES.get(code)?.wording;

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? tracePortalStage(code) : undefined),
  gaps: statuses.entries.filter((entry) => entry.stage === null).map((entry) => ({ code: entry.code, note: entry.note ?? '' })),
};
