import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { escapeRegExp } from '../../core/transport/text.js';
import statuses from './statuses.json' with { type: 'json' };

// A terminal's town and two-letter state, as `{place}` stands for it, in `normalizeStatusWording` form.
const PLACE = "[a-z][a-z .'-]{0,60}, [a-z]{2}";

/**
 * The Travel History's activities, the LTL carrier's own steps after "LTL - ", as recorded in
 * `statuses.json`. None carries a code; `{place}` stands for a terminal's town and state.
 */
const WORDINGS: readonly (readonly [RegExp, Stage])[] = statuses.entries.map((entry) => [
  new RegExp(`^${escapeRegExp(normalizeStatusWording(entry.wording)).replace(/\\\{place\\\}/g, PLACE)}$`),
  entry.stage as Stage,
]);

/** The stage the map gives an activity, if it knows it. */
export function accufrateMappedStage(wording: string): Stage | undefined {
  const normalized = normalizeStatusWording(wording);
  return WORDINGS.find(([pattern]) => pattern.test(normalized))?.[1];
}

/** An activity's stage from the map, else from the shared wording rules, else none, so it stays open for review. */
export function accufrateStage(wording: string): ClassifiedWording | null {
  const mapped = accufrateMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The page carries wording only; the map leaves none of it out on purpose. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : accufrateMappedStage(wording)),
  gaps: [],
  wholeWording: true,
};
