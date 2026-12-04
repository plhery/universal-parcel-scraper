import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * WREA's own map. No WREA record has been seen, so it holds no code or wording: the shared
 * wording rules stage the scans they read.
 */
export const WREA_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** A wording's stage by the shared wording rules, else nothing. */
export function wreaStage(wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
