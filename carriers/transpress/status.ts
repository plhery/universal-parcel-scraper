import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The stage of each step code statuses.json records. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** The stage of a Transpress step code. */
export const transpressCodeStage = (code: string): Stage | undefined => CODES.get(code);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? transpressCodeStage(code) : undefined),
  gaps: [],
};
