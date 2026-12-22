import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// Milestones are Cargo-IMP codes, a discrepancy has a code of its own; the wording is the myCargo page's.
const ENTRIES: ReadonlyMap<string, { wording: string; stage: Stage | null }> = new Map(statuses.entries
  .map((entry) => [entry.code, { wording: entry.wording, stage: entry.stage as Stage | null }]));

export const milestoneStage = (code: string): Stage | undefined => ENTRIES.get(code)?.stage ?? undefined;
export const milestoneWording = (code: string): string | undefined => ENTRIES.get(code)?.wording;

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? milestoneStage(code.toUpperCase()) : undefined),
  gaps: statuses.entries.filter((entry) => entry.stage === null).map((entry) => ({ code: entry.code, note: entry.note ?? '' })),
};
