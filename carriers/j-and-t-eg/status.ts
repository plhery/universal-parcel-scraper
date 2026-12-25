import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { jAndTMiddleEastLabel, jAndTStartsReturn } from '../j-and-t-middle-east/status.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The English labels of J&T's trackers for the Middle East and Mexico, which run on the same platform, as
 * `statuses.json` records them. Another label falls to the wording rules.
 */
const LABELS: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [normalizeStatusWording(jAndTMiddleEastLabel(entry.wording)), entry.stage as Stage]));

/** The stage the labels give a scan, whether or not the courier or a reason follows in brackets. */
export function jAndTEgMappedStage(label: string): Stage | undefined {
  return LABELS.get(normalizeStatusWording(label)) ?? LABELS.get(normalizeStatusWording(jAndTMiddleEastLabel(label)));
}

/** A scan's stage: its label, else the shared wording rules, else nothing. */
export function jAndTEgStage(label: string): ClassifiedWording | null {
  const mapped = jAndTEgMappedStage(label);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(label, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => jAndTEgMappedStage(wording),
  gaps: [],
  returnTrip: 'After a return this map reads (`Return`), the movements, rounds and signature are the parcel on its way back '
    + 'to the sender, as the adapter reads them.',
  startsReturn: (_code, wording) => jAndTStartsReturn(wording),
};
