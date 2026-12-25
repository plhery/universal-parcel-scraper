import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The labels J&T Express Middle East heads its scans with, in English, as `statuses.json` records them.
 * Only labels seen in replies are mapped; another label falls to the wording rules. A scan's
 * `statusCode` is kept as its provider code but stages nothing: the page reads it only to pick an icon,
 * and one code groups several labels.
 */
const LABELS: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [normalizeStatusWording(jAndTMiddleEastLabel(entry.wording)), entry.stage as Stage]));

/** A scan's label without the courier, the reason or the site the adapter adds to it. */
export function jAndTMiddleEastLabel(wording: string): string {
  return wording.replace(/\s+\(.*\)\s*$/su, '').replace(/^(Left (?:the sorting center|a carrier facility)) for\b.*$/isu, '$1');
}

// J&T heads every move `In transit` and says which one in the sentence under it: "The parcel has arrived at [Sample DC]
// sorting center", "The parcel left [Sample DC] sorting center and was sent to [Sample Station]".
const ARRIVED = /^The parcel has arrived at \[([^\]]{1,80})\] (sorting center|station)\b/iu;
const LEFT = /^The parcel left \[[^\]]{1,80}\] (sorting center|station) and was sent to \[([^\]]{1,80})\]/iu;
const HANDED_OVER = /^The parcel (?:had|has) been transported to the last-mile delivery party\b/iu;
const CUSTOMS_WAREHOUSE = /^The parcel has arrived (?:at )?(?:the )?customs warehouse\b/iu;
const MOVES: ReadonlySet<string> = new Set(['In transit', 'Shipped'].map(normalizeStatusWording));

/** What the sentence under a move's label says happened, in the words every language of the app has, with the site it names; undefined for one that says no more than the label. */
export function jAndTMiddleEastMove(label: string, sentence: string): string | undefined {
  if (!MOVES.has(normalizeStatusWording(label))) return undefined;
  const [, at, kind] = ARRIVED.exec(sentence) ?? [];
  if (at) return `${kind!.toLowerCase() === 'station' ? 'Arrived at a carrier facility' : 'Arrived at a sorting center'} (${at.trim()})`;
  const [, from, next] = LEFT.exec(sentence) ?? [];
  if (next) return `${from!.toLowerCase() === 'station' ? 'Left a carrier facility' : 'Left the sorting center'} for ${next.trim()}`;
  if (HANDED_OVER.test(sentence)) return 'Handed over to the local delivery company';
  return CUSTOMS_WAREHOUSE.test(sentence) ? 'Arrived at the customs warehouse' : undefined;
}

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
