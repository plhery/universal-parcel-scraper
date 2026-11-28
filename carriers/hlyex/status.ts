/**
 * Haolaiyun's rows carry their kind in `StateType`, which the parser keeps as the row's code;
 * `statuses.json` gives each kind's stage and the sentence the service writes with it, `…` standing
 * for the branches it names. A kind the map has not seen is staged by its sentence through the
 * shared wording rules.
 */
import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly code: string; readonly wording: string; readonly stage: string }
const ENTRIES: readonly Entry[] = statuses.entries;

const CODED: ReadonlyMap<string, Stage> = new Map(ENTRIES.map((entry) => [entry.code, entry.stage as Stage] as const));

/** A Haolaiyun row kind's stage, or undefined for a kind the map has not seen. */
export const hlyexCodeStage = (code: string): Stage | undefined => CODED.get(code);

export const statusMap: CarrierStatusMap = { stage: (code) => (code ? CODED.get(code) : undefined), gaps: [] };
