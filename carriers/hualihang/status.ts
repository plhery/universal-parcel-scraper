import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * No Hualihang wording has been seen, so the map is empty and a row takes the
 * shared wording rules, which read the onward carriers' scans. A row they do
 * not read has no stage.
 */
export function hualihangStage(wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };
