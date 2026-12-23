import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code?: string; readonly wording?: string; readonly stage?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/**
 * DpdEx's own scans carry a code, whatever their wording; the delivering
 * carrier's come without one, in English. The map is the codes recorded in
 * `statuses.json`.
 */
const CODES: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.code && entry.stage)
  .map((entry) => [entry.code!, entry.stage as Stage]));
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => !entry.code && entry.wording && entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording!), entry.stage as Stage]));

// The airport of departure has the cargo: the row gives the flight's planned departure and arrival, new on every flight.
const AT_DEPARTURE_AIRPORT = /^起运港已收货，预计[<>\d :-]{1,24}起飞，预计[<>\d :-]{1,24}到达(?:【[^】]{0,60}】)?$/u;
// The site a relayed scan names before its words: "【Example Transit Center】包裹已退回。".
const SITE = /^【[^】]{0,80}】\s*/u;

/** The stage the map holds for a scan, by its code, else by its wording, with or without the site before it. */
function mappedStage(code: string | null, wording: string): Stage | undefined {
  const worded = normalizeStatusWording(wording);
  return (code ? CODES.get(code) : undefined) ?? WORDINGS.get(worded.replace(SITE, '')) ?? (AT_DEPARTURE_AIRPORT.test(worded) ? 'in_transit' : undefined);
}

/** A scan's stage: its code, else its wording in the map, else the shared wording rules, else nothing. */
export function dpdexStage(wording: string, code = ''): ClassifiedWording | null {
  const mapped = mappedStage(code, wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about a scan, by its code, else by its wording. */
export const statusMap: CarrierStatusMap = {
  stage: mappedStage,
  gaps: [],
};
