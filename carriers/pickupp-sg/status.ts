import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const entries = statuses.entries as readonly { code?: string; wording: string; stage: string }[];

/** The timeline's actions, by code, with the English label the portal shows for each. */
const ACTIONS: ReadonlyMap<string, { label: string; stage: Stage }> = new Map(entries.flatMap((entry) => (
  entry.code ? [[entry.code, { label: entry.wording, stage: entry.stage as Stage }] as const] : [])));

/** The portal's labels, of the timeline's actions and of the order's displayed status. */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** A timeline action's label and stage; an action the portal does not label has none. */
export function pickuppSgAction(code: string): { label: string; stage: Stage } | undefined {
  return ACTIONS.get(code);
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? ACTIONS.get(code)?.stage : undefined) ?? WORDINGS.get(wording),
  gaps: [],
};
