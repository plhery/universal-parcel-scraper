import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The groups the tracking page sorts records into and the nodes of the rail it draws, by the code the lookup sends.
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

export const yesSpeedCodeStage = (code: string): Stage | undefined => CODES.get(code);

/**
 * Yes-speed's groups and rail nodes. WARNING stays unstaged: the page labels it 预警 (a warning) in Chinese and
 * Pre-alert in English and Spanish. HUB and DISPATCH, the rail's first and fifth nodes, take the row's wording.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code) : undefined),
  gaps: [{ code: 'WARNING', note: 'The tracking page labels this group 预警 (a warning) in Chinese and Pre-alert in English and Spanish, so it names no stage.' }],
};
