import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The line's rows carry a code beside their English and Chinese; Canada Post's rows, which the tracker copies,
 * carry English alone. The English wording decides. The map is the wording recorded in `statuses.json`.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) =>
  [normalizeStatusWording(entry.wording), entry.stage as Stage] as const));

/** A scan's stage: the map, else the shared wording rules, else nothing. */
export function ybdStage(wording: string): ClassifiedWording | null {
  const mapped = WORDINGS.get(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The map reads the scans' wording; a code decides nothing. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => WORDINGS.get(wording), gaps: [] };
