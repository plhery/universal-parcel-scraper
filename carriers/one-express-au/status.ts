/**
 * OneExpress's rows: a text without a code, most after the country the scan was made in. A text `statuses.json` does
 * not list goes through the shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** A row's text without the country ahead of it: "Processed at origin facility" from "CHINA: Processed at origin facility". */
const withoutCountry = (description: string): string => description.replace(/^[A-Z][A-Z .'-]{2,40}?\s*[:：]\s*(?=\S)/i, '');
const stageOf = (wording: string): Stage | undefined => WORDINGS.get(wording) ?? WORDINGS.get(withoutCountry(wording));

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => stageOf(wording),
  gaps: [],
  wholeWording: true,
};

/** A row's stage, by its text in `statuses.json`, else by the shared wording rules, or none. */
export function oneExpressStage(description: string): ClassifiedWording | null {
  const stage = stageOf(normalizeStatusWording(description));
  if (stage) return { stage, source: 'carrier_map' };
  const worded = classifyWording(withoutCountry(description), 'in_transit');
  return worded.source !== 'none' ? worded : null;
}
