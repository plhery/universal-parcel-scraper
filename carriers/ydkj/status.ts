import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * YDKJ's own map. No YDKJ box has been kept as a sample, so it holds no code or wording: the shared wording rules
 * stage the statuses and rows they read.
 */
export const YDKJ_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** A wording's stage by the shared wording rules, else nothing. */
export function ydkjStage(wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
