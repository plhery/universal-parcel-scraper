import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The tracking page's `estado` codes, its label for each and the stage each gives, as statuses.json
 * records them. A code without a stage is a notice that keeps the stage of the scan before it.
 */
const LABELS: ReadonlyMap<string, string> = new Map(statuses.entries.map((entry) => [entry.code, entry.wording]));
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.stage)
  .map((entry) => [entry.code, entry.stage as Stage]));
const NOTICES = statuses.entries.filter((entry) => !entry.stage);

/** An `estado` as the page reads it: upper case, spaces as hyphens. */
export const epickCode = (value: string): string => value.toUpperCase().trim().split(/\s+/u).join('-');

/** The page's label for a code, if it has one. */
export const epickLabel = (code: string): string | undefined => LABELS.get(code);

/** The stage a code gives, if the map knows it. */
export const epickStage = (code: string): Stage | undefined => STAGES.get(code);

export const statusMap: CarrierStatusMap = {
  codeKey: epickCode,
  stage: (code) => (code ? epickStage(epickCode(code)) : undefined),
  gaps: NOTICES.map((entry) => ({ code: entry.code, note: entry.note! })),
};
