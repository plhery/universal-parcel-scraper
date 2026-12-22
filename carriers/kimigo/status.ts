import type { Stage } from '../../generated/catalog.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const STEPS = new Map(statuses.entries.map((entry) => [entry.code, { stage: entry.stage as Stage, wording: entry.wording }]));
const STAGES = new Map(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The stage of one of MyPoint's step codes and the words its page shows for it, or nothing for a code it does not draw. */
export const kimigoStep = (code: string) => STEPS.get(code);

/** MyPoint's replies carry step codes; its page words them. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code === null ? undefined : STEPS.get(code)?.stage) ?? STAGES.get(wording),
  gaps: [],
};
