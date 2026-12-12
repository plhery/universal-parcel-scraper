import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/** A timeline action's English label, as the portal shows it, and its stage. */
export interface PickuppAction {
  readonly label: string;
  readonly stage: Stage;
}

type Entry = { code?: string; wording: string; stage: string; language: string };

/**
 * A Pickupp region's vocabulary from its `statuses.json`: the timeline's actions by code, with the English
 * label the portal shows for each, and the portal's labels of the actions and of the order's displayed status.
 */
export function pickuppVocabulary(list: readonly Entry[]): { action: (code: string) => PickuppAction | undefined; statusMap: CarrierStatusMap } {
  const actions: ReadonlyMap<string, PickuppAction> = new Map(list.flatMap((entry) => (
    entry.code && entry.language === 'en' ? [[entry.code, { label: entry.wording, stage: entry.stage as Stage }] as const] : [])));
  const wordings: ReadonlyMap<string, Stage> = new Map(list.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
  return {
    action: (code) => actions.get(code),
    statusMap: {
      stage: (code, wording) => (code ? actions.get(code)?.stage : undefined) ?? wordings.get(wording),
      gaps: [],
    },
  };
}
