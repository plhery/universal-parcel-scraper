import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap, type IntentionalStatusGap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage?: string; readonly note: string }

/** VIPex's wordings, as its statuses.json records them: the journey its tracking page draws. */
const WORDINGS: ReadonlyMap<string, Stage> = new Map((statuses.entries as readonly Entry[])
  .filter((entry) => entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

// The tracker's not-found message, which is not a scan.
const gaps: IntentionalStatusGap[] = (statuses.entries as readonly Entry[])
  .filter((entry) => !entry.stage)
  .map(({ wording, note }) => ({ wording: normalizeStatusWording(wording), note }));

/** A status or step's stage: VIPex's own wording, else the shared rules, else nothing. */
export function vipexStage(wording: string): ClassifiedWording | null {
  const mapped = WORDINGS.get(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => WORDINGS.get(wording),
  gaps,
};
