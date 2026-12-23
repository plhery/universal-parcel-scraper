/**
 * The status codes of Qiantong's tracker, with the wording its page's legend gives each. Rows carry no code and
 * are staged by the shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const CODED: ReadonlyMap<string, { stage: Stage; wording: string }> = new Map(statuses.entries
  .map((entry) => [entry.code, { stage: entry.stage as Stage, wording: entry.wording }]));

/** The code of a waybill on its way back to its sender (退回); 退签, code 4, is the sender's signature. */
export const SENT_BACK = '6';

export const qiantongCodeStage = (code: string): Stage | undefined => CODED.get(code)?.stage;
export const qiantongStatusText = (code: string): string | undefined => CODED.get(code)?.wording;

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODED.get(code)?.stage : undefined),
  gaps: [],
};

/** A row's stage by the shared wording rules, or none. */
export function qiantongRowStage(description: string): ClassifiedWording | null {
  const worded = classifyWording(description, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}
