import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { code: string; wording?: string; stage: string }
const ENTRIES: readonly Entry[] = statuses.entries;
/** The codes the tracking page itself marks complete, whatever their words. */
const COMPLETE = new Map(ENTRIES.flatMap(row => row.wording ? [] : [[row.code, row.stage as Stage] as const]));
const WORDINGS = new Map(ENTRIES.flatMap(row => row.wording ? [[normalizeStatusWording(row.wording), row.stage as Stage] as const] : []));
/** Neighbour Express's services number their steps differently, so 520 is the delivery round in one and the delivery in another. */
const STAGES = new Map<string, Set<Stage>>();
for (const row of ENTRIES) STAGES.set(row.code, (STAGES.get(row.code) ?? new Set()).add(row.stage as Stage));
const codeAlone = (code: string): Stage | undefined => {
  const stages = STAGES.get(code);
  return stages?.size === 1 ? [...stages][0] : undefined;
};

export const neighbourStage = (code: string | null, wording: string): Stage | undefined =>
  (code === null ? undefined : COMPLETE.get(code)) ?? WORDINGS.get(normalizeStatusWording(wording))
  ?? (code === null ? undefined : codeAlone(code));
export const statusMap: CarrierStatusMap = { stage: neighbourStage, gaps: [] };
