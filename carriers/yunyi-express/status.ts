import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * A row's stage by the shared wording rules. No Yunyi International Express record has been seen, so the firm's own map holds no
 * wording; a row the rules do not read keeps no stage.
 */
export function yunyiExpressStage(description: string): ClassifiedWording | null {
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };
