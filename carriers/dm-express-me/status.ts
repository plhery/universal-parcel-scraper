import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** DM Express's status names, as its statuses.json records them from the tracking page's script. */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The stage DM Express's own status name gives, if it is one. */
export const dmExpressStage = (wording: string): Stage | undefined => WORDINGS.get(normalizeStatusWording(wording));

/** A status's stage: DM Express's own name, else the shared rules, else nothing. */
export function dmExpressWording(wording: string): ClassifiedWording | null {
  const mapped = dmExpressStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => dmExpressStage(wording),
  gaps: [],
  wholeWording: true,
};
