import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The codes Svuum's statuses carry, as its tracker answered them for a public sample; the shared wording rules
 * stage a status of another code.
 */
const ENTRIES = statuses.entries as readonly { code: string; stage?: Stage }[];
const CODED: ReadonlyMap<string, Stage> = new Map(ENTRIES.flatMap((entry) => (entry.stage ? [[entry.code, entry.stage]] : [])));

/** The stage of a status code, upper case. */
export const svuumStage = (code: string): Stage | undefined => CODED.get(code);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? svuumStage(code.toUpperCase()) : undefined),
  gaps: [],
};
