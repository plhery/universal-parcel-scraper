import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage: string | null }
const ENTRIES: readonly Entry[] = statuses.entries;

// The sailing with its vessel and voyage: "【ATD】大船启航，船名航次：…".
const SAILED = /^(【atd】大船启航，船名航次：).+$/;

/** The key a row is listed under: the sailing's vessel and voyage stand as "…". */
const key = (wording: string): string => normalizeStatusWording(wording).replace(SAILED, '$1…');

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
