import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Uxin Supply Chain's own map. No Uxin Supply Chain record has been seen, so it holds no code or wording: the
 * shared wording rules stage the scans they read.
 */
export const YOUXIN_SUPPLY_CHAIN_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** A scan's stage by the shared wording rules, else nothing. */
export function youxinSupplyChainStage(wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
