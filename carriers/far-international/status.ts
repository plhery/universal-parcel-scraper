import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording?: string; readonly stage?: string | null; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/**
 * FAR's scans are its warehouse's and air line's wording in Chinese with an
 * English translation, of which the parser keeps the English, then the
 * last-mile carrier's own wording in English or Chinese. The map is the
 * wording recorded in `statuses.json`; other wording goes to the shared rules.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.wording && entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording!), entry.stage as Stage]));

// InPost's round in Britain with the hours it is due between, which the map holds as ellipses.
const DUE = /^(your parcel is with one of our drivers for delivery \(due between )\d{1,2}:\d{2} ?- ?\d{1,2}:\d{2}\)$/;

// Its delivery to a safe place, with a few words of the place in brackets.
const SAFE_PLACE = /^(your parcel has been delivered to a safe place )\(.+\)$/;

const mappedStage = (wording: string): Stage | undefined => WORDINGS.get(wording)
  ?? WORDINGS.get(wording.replace(DUE, '$1… - …)').replace(SAFE_PLACE, '$1(…)'));

/** A scan's stage: the map, else the shared wording rules, else nothing. */
export function farStage(wording: string): ClassifiedWording | null {
  const mapped = mappedStage(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

// A row the map lists without a stage, such as the safe place the recipient chose: it moves nothing.
const GAPS = ENTRIES.flatMap((entry) => (entry.wording && !entry.stage ? [{ wording: normalizeStatusWording(entry.wording), note: entry.note ?? '' }] : []));

/** The tracker gives no scan codes, so the map reads the wording alone. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => mappedStage(wording),
  gaps: GAPS,
  wholeWording: true,
};
