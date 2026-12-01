import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * A row's stage by the shared wording rules. No Meiyi record has been seen, so the line's own
 * map holds no wording; a row the rules do not read keeps no stage.
 */
export function meiyiStage(wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };
