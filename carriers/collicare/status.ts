import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** ColliCare's status codes and their stages, as statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** The stage of a ColliCare status code, or undefined for `unknown`, the code of a step the tracker does not translate. */
export const collicareCodeStage = (code: string): Stage | undefined => CODES.get(code);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? collicareCodeStage(code) : undefined),
  gaps: [],
};
