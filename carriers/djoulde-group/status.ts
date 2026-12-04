import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The stage of one of the statuses Djoulde Group's tracking page lists, by its wording. */
export function djouldeStage(label: string | null | undefined): Stage | undefined {
  return label ? STAGES.get(normalizeStatusWording(label)) : undefined;
}

export const statusMap: CarrierStatusMap = { stage: (code, wording) => djouldeStage(code ?? wording), gaps: [] };
