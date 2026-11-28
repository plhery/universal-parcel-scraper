/**
 * Each of Qi'anli's rows opens with a short label in bold, such as 已发车 or 已签收, which the
 * adapter keeps as the row's code. `statuses.json` gives each label's stage; a label with a null
 * stage is a notice the map leaves without one on purpose. A row under a label no entry lists goes
 * through the shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const ENTRIES: ReadonlyMap<string, Stage | null> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage | null]));

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? ENTRIES.get(code) ?? undefined : undefined),
  gaps: statuses.entries.filter((entry) => entry.stage === null).map((entry) => ({ code: entry.code, note: entry.note })),
};

/** A row's stage: its label's, else the shared wording rules' on its text, or null for a notice or text neither reads. */
export function qalwlStage(code: string, wording: string): ClassifiedWording | null {
  if (ENTRIES.has(code)) {
    const stage = ENTRIES.get(code);
    return stage ? { stage, source: 'carrier_map' } : null;
  }
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
