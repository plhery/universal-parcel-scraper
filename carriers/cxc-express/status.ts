/**
 * CXC's rows carry a step code, 0 to 11, that the tracking page labels (未收件 … 已出場); `statuses.json` gives the
 * clear ones their stage. The 回件 steps (6, 7, 10) and the 獨立件 mark (9) are left without one on purpose: 回件 is
 * both a return of the item and the return slip a courier brings back after a delivery, and the label does not say
 * which. A code the map does not list is read from the row's words through the shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** The page's label for each step code. */
export const CXC_LABELS: ReadonlyMap<string, string> = new Map([
  ...statuses.entries.map((entry) => [entry.code, entry.wording] as const),
  ['6', '回件入場'], ['7', '回件出場'], ['9', '獨立件'], ['10', '已回件'],
]);

const GAPS = [
  { code: '6', note: 'Return Arrived (回件入場) in the tracking page\'s labels: a returned item or a return slip reached the depot; it keeps the stage of the row before it.' },
  { code: '7', note: 'Return Dispatched (回件出場) in the tracking page\'s labels: a returned item or a return slip left the depot; it keeps the stage of the row before it.' },
  { code: '9', note: 'Independent (獨立件) in the tracking page\'s labels: a mark on the item, not a step; it keeps the stage of the row before it.' },
  { code: '10', note: 'Returned (已回件) in the tracking page\'s labels: a returned item or a return slip reached its sender; it keeps the stage of the row before it.' },
] as const;
const GAP_CODES = new Set<string>(GAPS.map((gap) => gap.code));

/** A row's stage by its step code, else by its words; null when neither gives one or the code is a gap. */
export function cxcStage(code: string, description: string): ClassifiedWording | null {
  const stage = CODES.get(code);
  if (stage) return { stage, source: 'carrier_map' };
  if (GAP_CODES.has(code)) return null;
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = { stage: (code) => (code ? CODES.get(code) : undefined), gaps: GAPS };
