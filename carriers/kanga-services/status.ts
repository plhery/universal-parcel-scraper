import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { statusMap as pegasusStatuses } from '../tas-courier/status.js';
import statuses from './statuses.json' with { type: 'json' };

// Kanga's statuses, mostly those of ACS Courier, which delivers outside its own network, with the stage each means.
const WORDED: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.stage !== undefined).map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
// Statuses left without a stage on purpose, with the reason.
const GAPS = statuses.entries.filter((entry) => entry.stage === undefined)
  .map((entry) => ({ wording: normalizeStatusWording(entry.wording), note: entry.note }));
const GAP_WORDINGS = new Set(GAPS.map((gap) => gap.wording));

// Kanga's wordings, else the ones TAS Courier's list gives the same software's statuses.
function mapped(code: string | null, wording: string): Stage | undefined {
  return WORDED.get(normalizeStatusWording(wording)) ?? pegasusStatuses.stage(code, wording);
}

/** A status's stage: the map, else the shared wording rules, else nothing, which keeps it visible for review. */
export function kangaStage(wording: string): ClassifiedWording | null {
  const stage = mapped(null, wording);
  if (stage) return { stage, source: 'carrier_map' };
  if (GAP_WORDINGS.has(normalizeStatusWording(wording))) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** Statuses have no code; each is staged by its whole wording. */
export const statusMap: CarrierStatusMap = {
  stage: mapped,
  gaps: GAPS,
  wholeWording: true,
};
