import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage: string | null; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

// Rows naming a vessel, port, date or depot, listed with "…" in its place: the sailing's vessel and voyage, the
// loading's vessel and expected departure, and the expected and actual arrival's port. The depot of the Australian
// delivery service, listed as "…" before its step in 【】, is the row's place.
const VARIABLE: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(【atd】大船启航，船名航次：).+$/, '$1…'],
  [/^(【etd】 ?container loaded into ).+$/, '$1…'],
  [/^(【eta】 ?estimate arrive at port ).+$/, '$1…'],
  [/^(【ata】 ?sea vessel arrived at ).+$/, '$1…'],
  [/^【[^】]+】 ?(【(?:开始派送|转运中|已送达)】)/, '$1'],
];

// The Australian delivery service's step with its depot before it: "【SAMPLETOWN QLD】 【转运中】Transferred".
const DEPOT = /^【([^】]*\p{L}[^】]*)】\s*(【(?:开始派送|转运中|已送达)】.*)$/u;

/** The depot or town a row of the Australian delivery service opens with, and its words after it. */
export function jingshengxinPlace(wording: string): { location: string; wording: string } | null {
  const depot = DEPOT.exec(wording);
  return depot ? { location: depot[1]!, wording: depot[2]! } : null;
}

/** The key a row is listed under: a vessel, port or date stands as "…", and the depot is left out. */
const key = (wording: string): string => VARIABLE
  .reduce((text, [pattern, listed]) => text.replace(pattern, listed), normalizeStatusWording(wording));

// The ship's expected arrival, a forecast between the scans: the map lists it without a stage.
const NOTICES: ReadonlyMap<string, string> = new Map(ENTRIES.filter((entry) => !entry.stage && entry.note).map((entry) => [key(entry.wording), entry.note!]));
const MAP: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.stage)
  .map((entry) => [key(entry.wording), entry.stage as Stage]));

/** A row's stage from the line's own wordings, else the shared wording rules. */
export function jingshengxinStage(wording: string): ClassifiedWording | null {
  const stage = MAP.get(key(wording));
  if (stage) return { stage, source: 'carrier_map' };
  if (NOTICES.has(key(wording))) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => MAP.get(key(wording)),
  gaps: [],
  gapNote: (_code, wording) => NOTICES.get(key(wording)),
};
