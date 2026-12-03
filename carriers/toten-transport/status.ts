/**
 * Toten Transport's scan wording. The tracking page shows each status by the first of its phrases the
 * status contains, in this order, and translates any other word for word. statuses.json records the
 * phrases in the page's order with the stage of the label it shows for them.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const PHRASES: readonly (readonly [string, Stage])[] = statuses.entries
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage] as const);

/** The stage of the page's first phrase the wording contains. */
function phraseStage(wording: string): Stage | undefined {
  const words = normalizeStatusWording(wording);
  return PHRASES.find(([phrase]) => words.includes(phrase))?.[1];
}

/** A scan's stage: the tracking page's phrases, else the shared rules, else nothing. */
export function totenStage(wording: string): ClassifiedWording | null {
  const mapped = phraseStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => phraseStage(wording),
  gaps: [],
};
