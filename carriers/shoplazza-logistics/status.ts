import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Shoplazza Logistics's own map. No Shoplazza Logistics record has been seen, so it holds no code or wording: the
 * shared wording rules stage the scans they read.
 */
export const SHOPLAZZA_LOGISTICS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** A scan's stage by the shared wording rules, else nothing. */
export function shoplazzaLogisticsStage(wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
