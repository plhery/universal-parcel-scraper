import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The labels J&T Express Middle East heads its scans with, in English, as `statuses.json` records them.
 * Only labels seen in replies are mapped; another label falls to the wording rules. A scan's
 * `statusCode` is kept as its provider code but stages nothing: the page reads it only to pick an icon,
 * and one code groups several labels.
 */
const LABELS: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** A scan's label without the courier or the reason the adapter adds to it in brackets. */
export const jAndTMiddleEastLabel = (wording: string): string => wording.replace(/\s+\(.*\)\s*$/su, '');

/** The stage J&T Express Middle East's labels give a scan. */
export function jAndTMiddleEastMappedStage(label: string): Stage | undefined {
  return LABELS.get(normalizeStatusWording(label)) ?? LABELS.get(normalizeStatusWording(jAndTMiddleEastLabel(label)));
}

/** A scan's stage: its label, else the shared wording rules, else nothing. */
export function jAndTMiddleEastStage(label: string): ClassifiedWording | null {
  const mapped = jAndTMiddleEastMappedStage(label);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(label, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

const RETURN_STARTS: ReadonlySet<string> = new Set(['Return', 'Returned parcel registration'].map(normalizeStatusWording));

/** Whether a label starts the way back to the sender: `Return`, or the station's request for it. The signature or `Returned signed` ends it. */
export const jAndTStartsReturn = (label: string): boolean => RETURN_STARTS.has(normalizeStatusWording(jAndTMiddleEastLabel(label)));

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => jAndTMiddleEastMappedStage(wording),
  gaps: [],
  returnTrip: 'After a return this map reads (`Return`, `Returned parcel registration`), the movements, rounds and signature are the parcel on its way back '
    + 'to the sender, as the adapter reads them.',
  startsReturn: (_code, wording) => jAndTStartsReturn(wording),
};
