import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Huoyou Tianxia's own map. No Huoyou Tianxia record has been seen, so it holds no code or wording: the
 * shared wording rules stage the scans they read.
 */
export const HUOYOU_TIANXIA_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** A scan's stage by the shared wording rules, else nothing. */
export function huoyouTianxiaStage(wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
