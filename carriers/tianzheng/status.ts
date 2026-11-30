/**
 * Tianzheng's rows are its staff's English sentences for each step of the line; the record names
 * the parcel's state by a `trackstatus` code. A text the map does not know goes through the shared
 * wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording: string; readonly stage: string }
const ENTRIES: readonly Entry[] = statuses.entries;

const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.code)
  .map((entry) => [entry.code!, entry.stage as Stage]));
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => !entry.code)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The stage of a record's `trackstatus`, or undefined for a code the map does not list. */
export const tianzhengStatusStage = (code: string): Stage | undefined => CODES.get(code);

/** A row's stage: the map, else the shared wording rules, else none. */
export function tianzhengStage(description: string): ClassifiedWording | null {
  const mapped = WORDINGS.get(normalizeStatusWording(description));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}

/** What the map says about a record's code or a row's wording. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : WORDINGS.get(wording)),
  gaps: [],
};
