import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap, type IntentionalStatusGap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * GCX's tracker words each scan twice, in English and in Hebrew, without a code. statuses.json lists both
 * wordings with their stage; an entry without one is a notice that moves nothing.
 */
const ENTRIES = statuses.entries as readonly { wording: string; stage?: Stage; note?: string }[];
const STAGES: ReadonlyMap<string, Stage> = new Map(ENTRIES.flatMap((entry) =>
  entry.stage ? [[normalizeStatusWording(entry.wording), entry.stage] as const] : []));
const GAPS: readonly IntentionalStatusGap[] = ENTRIES.flatMap((entry) =>
  !entry.stage && entry.note ? [{ wording: normalizeStatusWording(entry.wording), note: entry.note }] : []);

/** The stage of a scan by its English wording, else its Hebrew one. */
export function gcxStage(english: string, hebrew: string): Stage | undefined {
  return STAGES.get(normalizeStatusWording(english)) ?? STAGES.get(normalizeStatusWording(hebrew));
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code === null ? STAGES.get(wording) : undefined),
  gaps: GAPS,
  wholeWording: true,
};
