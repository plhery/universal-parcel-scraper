import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// e-Courier's events and milestones, as its tracking pages name them, with the stage each means.
const WORDED: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.stage !== undefined).map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

function mapped(_code: string | null, wording: string): Stage | undefined {
  return WORDED.get(normalizeStatusWording(wording));
}

/** An event's stage: the map, else the shared wording rules, else nothing, which keeps it visible for review. */
export function ecourierStage(wording: string): ClassifiedWording | null {
  const stage = mapped(null, wording);
  if (stage) return { stage, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/**
 * Events have no code apart from their name; each is staged by its whole wording. A signature or
 * proof taken at a stop moves nothing, so it keeps the stage of the event before it.
 */
export const statusMap: CarrierStatusMap = {
  stage: mapped,
  gaps: statuses.entries.flatMap((entry) => entry.stage ? [] : [{ wording: normalizeStatusWording(entry.wording), note: entry.note }]),
  wholeWording: true,
};
