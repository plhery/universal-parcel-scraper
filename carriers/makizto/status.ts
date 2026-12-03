import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/** The four statuses Makizto's tracking app gives a shipment and each change in its timeline. */
const STAGES: ReadonlyMap<string, Stage> = new Map([
  ['pending', 'registered'], // Booked and waiting for its pickup, as the app's SMS says.
  ['in transit', 'in_transit'],
  ['delivered', 'delivered'],
  ['failed', 'failed_attempt'], // The app's message calls it a delivery attempt that did not deliver.
]);

export function makiztoStage(code: string | null): Stage | undefined {
  return code ? STAGES.get(normalizeStatusWording(code)) : undefined;
}

export const statusMap: CarrierStatusMap = { stage: (code, wording) => makiztoStage(code ?? wording), gaps: [] };
