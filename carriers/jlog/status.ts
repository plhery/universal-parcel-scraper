import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const entries = statuses.entries as readonly { wording: string; stage: string }[];

/** JLog's event wordings, which carry no code. */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/**
 * The milestones before a dash, such as "Delivered" in "Delivered — Recipient details entered…":
 * the dash adds the driver app's step, which another event of the same milestone may word otherwise.
 */
const MILESTONES: ReadonlyMap<string, Stage> = new Map(entries.flatMap((entry): [string, Stage][] => {
  const dash = entry.wording.indexOf(' — ');
  return dash > 0 ? [[normalizeStatusWording(entry.wording.slice(0, dash)), entry.stage as Stage]] : [];
}));

/** The stage JLog's map gives a wording in `normalizeStatusWording` form; one it does not list has none. */
export function jlogMappedStage(wording: string): Stage | undefined {
  const whole = WORDINGS.get(wording);
  if (whole) return whole;
  const dash = wording.indexOf(' — ');
  return dash > 0 ? MILESTONES.get(wording.slice(0, dash)) : undefined;
}

/** An event's stage: the map, else the shared wording rules, else nothing. */
export function jlogStage(wording: string): ClassifiedWording | null {
  const mapped = jlogMappedStage(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => jlogMappedStage(wording),
  gaps: [],
};
