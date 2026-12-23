/**
 * Jinyue's status keys, which the tracking page labels through `trackStatus` (待处理 … 已退回); `statuses.json` gives
 * the clear ones their stage. `completed` (已完结) and `unknown` (未知状态) are left without one on purpose: a closed
 * file does not say whether the shipment was delivered, and an unknown status says nothing. A scan without a key
 * is read from its words through the shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

const GAPS = [
  { code: 'completed', note: 'Completed (已完结) in the tracking page\'s labels: the file is closed, which does not say whether the shipment was delivered; it keeps the stage of the scan before it.' },
  { code: 'unknown', note: 'Unknown (未知状态) in the tracking page\'s labels: the status says nothing; it keeps the stage of the scan before it.' },
] as const;
const GAP_CODES = new Set<string>(GAPS.map((gap) => gap.code));

/** Whether a value is one of the page's status keys. */
export const isJinyueKey = (value: string) => CODES.has(value) || GAP_CODES.has(value);

/** Whether a status key is the shipment's way back to its sender. */
export const isJinyueReturning = (key: string) => key === 'returning';

/** A scan's stage by its status key, else by its words; null when neither gives one or the key is a gap. */
export function jinyueStage(code: string, description: string): ClassifiedWording | null {
  const stage = CODES.get(code);
  if (stage) return { stage, source: 'carrier_map' };
  if (GAP_CODES.has(code)) return null;
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = { stage: (code) => (code ? CODES.get(code) : undefined), gaps: GAPS };
