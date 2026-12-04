/**
 * No Ouxiang status has been seen, so the carrier has no wordings of its own: a status is staged by the shared
 * wording rules, and one they do not read has no stage.
 */
import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** A status's stage by the shared wording rules, or none. */
export function ouxiangStage(description: string): ClassifiedWording | null {
  if (!description) return null;
  const worded = classifyWording(description, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}
