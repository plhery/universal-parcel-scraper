import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Baicheng Bangyun's own map. No Baicheng Bangyun record has been seen, so it holds no code or wording: the
 * shared wording rules stage the scans they read.
 */
export const BAICHENG_BANGYUN_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** A scan's stage by the shared wording rules, else nothing. */
export function baichengBangyunStage(wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
