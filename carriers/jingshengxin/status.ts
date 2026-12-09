import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage: string | null }
const ENTRIES: readonly Entry[] = statuses.entries;

// Rows naming a vessel, port, date or depot, listed with "…" in its place: the sailing's vessel and voyage, the
// loading's vessel and expected departure, the expected and actual arrival's port, and the depot of the Australian
// delivery service before its step in 【】.
const VARIABLE: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(【atd】大船启航，船名航次：).+$/, '$1…'],
  [/^(【etd】 ?container loaded into ).+$/, '$1…'],
  [/^(【eta】 ?estimate arrive at port ).+$/, '$1…'],
  [/^(【ata】 ?sea vessel arrived at ).+$/, '$1…'],
  [/^【[^】]+】 ?(【(?:开始派送|转运中|已送达)】)/, '【…】 $1'],
];

/** The key a row is listed under: a vessel, port, date or depot stands as "…". */
const key = (wording: string): string => VARIABLE
  .reduce((text, [pattern, listed]) => text.replace(pattern, listed), normalizeStatusWording(wording));

const MAP: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.stage)
  .map((entry) => [key(entry.wording), entry.stage as Stage]));

/** A row's stage from the line's own wordings, else the shared wording rules. */
export function jingshengxinStage(wording: string): ClassifiedWording | null {
  const stage = MAP.get(key(wording));
  if (stage) return { stage, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => MAP.get(key(wording)),
  gaps: [],
};
