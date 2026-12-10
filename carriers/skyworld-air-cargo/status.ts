import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The checkpoint names SkyWorld Air Cargo's tracker gives an air waybill's rows, as `statuses.json` records them.
 * The name comes without a code, so the map reads it whole.
 */
const CHECKPOINTS: ReadonlyMap<string, Stage> = new Map(statuses.entries.map(({ wording, stage }) => [normalizeStatusWording(wording), stage as Stage]));

/** A checkpoint's stage: its name, else the shared wording rules, else nothing. */
export function skyworldStage(checkpoint: string): ClassifiedWording | null {
  const mapped = CHECKPOINTS.get(normalizeStatusWording(checkpoint));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(checkpoint, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code === null ? CHECKPOINTS.get(wording) : undefined),
  gaps: [],
  wholeWording: true,
};
