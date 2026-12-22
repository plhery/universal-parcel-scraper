import type { Stage } from '../../generated/catalog.js';
import type { CarrierResult } from './index.js';

const FINAL_STAGES: ReadonlySet<string> = new Set<Stage>(['delivered', 'returned']);

export const isFinalStage = (stage: string | null | undefined): boolean => FINAL_STAGES.has(stage ?? '');

/** Drops a result's estimate, which does not outlive the delivery or the return. */
export function endEstimate(result: CarrierResult): void {
  if (result.expected_delivery != null) result.expected_delivery = null;
  delete result.expected_delivery_from;
}
