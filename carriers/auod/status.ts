/**
 * AUOD's rows: a text without a code. The Sydney warehouse, flight and clearance rows are AUOD's own; after
 * clearance the tracker relays the courier in China, whose rows name a branch in brackets or a pickup point. An
 * entry of `statuses.json` records a text with those places as ellipses; a text the map does not know goes through the
 * shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The form a text is listed under: each bracketed place as 【…】, a pickup point and its place as `[代收点](…)…`. */
const template = (wording: string): string => wording.replace(/【[^】]*】/gu, '【…】')
  .replace(/\[代收点\]\([^()]*\)[^，,。；;]*/gu, '[代收点](…)…');

const TEMPLATES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .map((entry) => [template(normalizeStatusWording(entry.wording)), entry.stage as Stage]));

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => TEMPLATES.get(template(wording)),
  gaps: [],
  wholeWording: true,
};

/** A row's stage, by its text in `statuses.json`, else by the shared wording rules, or none. */
export function auodStage(description: string): ClassifiedWording | null {
  const stage = TEMPLATES.get(template(normalizeStatusWording(description)));
  if (stage) return { stage, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}
