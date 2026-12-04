import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** Credifin's event descriptions and states, as its statuses.json records them. */
const WORDINGS: readonly (readonly [string, Stage])[] = statuses.entries
  .filter((entry) => entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage] as const);

/**
 * The stage of one of Credifin's wordings. The origin branch and hub descriptions carry the place after the
 * wording, so a wording followed by a space and more words is read as the wording itself.
 */
function ownStage(wording: string): Stage | undefined {
  const normalized = normalizeStatusWording(wording);
  if (!normalized) return undefined;
  return WORDINGS.find(([own]) => normalized === own || normalized.startsWith(`${own} `))?.[1];
}

/**
 * A scan's stage: a delivered state first, as the page colours it, then the description, then the state,
 * then the shared rules on the description, else nothing.
 */
export function credifinStage(description: string, state: string): ClassifiedWording | null {
  const byState = ownStage(state);
  if (byState === 'delivered') return { stage: byState, source: 'carrier_map' };
  const own = ownStage(description) ?? byState;
  if (own) return { stage: own, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => ownStage(wording), gaps: [] };
