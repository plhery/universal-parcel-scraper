/**
 * No ExigentExpress scan has been seen, so the carrier has no state names of its own: a scan is staged by the
 * shared wording rules, for its state's name and then for the sentence that explains the state, and one
 * they do not read has no stage.
 */
import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** A scan's stage by the shared wording rules, for its state and then its explanation, or none. */
export function exigentExpressStage(state: string, detail: string): ClassifiedWording | null {
  for (const wording of [state, detail]) {
    const worded = wording ? classifyWording(wording, 'in_transit') : null;
    if (worded && worded.source !== 'none') return worded;
  }
  return null;
}
