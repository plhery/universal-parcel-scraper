import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const STAGES: ReadonlyMap<string, Stage> = new Map([
  ['GOT', 'accepted'],
  ['DEPARTURE_S', 'in_transit'],
  ['UNLOAD_IN', 'in_transit'],
  ['UNLOAD_OUT', 'in_transit'],
  ['DEPARTURE_C', 'in_transit'],
  ['ARRIVAL_C', 'in_transit'],
  ['ARRIVAL_S', 'in_transit'],
  ['DEPOT_TO_VEHICLE', 'in_transit'],
  ['SENT_SCAN', 'out_for_delivery'],
  ['SIGN', 'delivered'],
] as const);

/** The stage of a scan type; a signature that speaks of a return says nothing about the delivery. */
export function aneStage(code: string, wording?: unknown): Stage | undefined {
  const type = code.toUpperCase();
  return type === 'SIGN' && typeof wording === 'string' && /退/u.test(wording) ? undefined : STAGES.get(type);
}

export const statusMap: CarrierStatusMap = { stage: (code, wording) => code ? aneStage(code, wording) : undefined, gaps: [] };
