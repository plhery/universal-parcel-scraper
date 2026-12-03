import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Forex Cargo Australia's statuses are free English text without codes, such as a box accepted at its
 * Australian office. They follow the shared English rules; a status they do not read stays unstaged.
 */
export function forexCargoAuStage(wording: string): ClassifiedWording | null {
  const classified = classifyWording(wording, 'in_transit');
  return classified.source === 'none' ? null : classified;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : forexCargoAuStage(wording)?.stage),
  gaps: [],
};
