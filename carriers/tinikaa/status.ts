import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/** The delivery statuses the tracking page's script knows, by the code it receives. */
const STAGES: ReadonlyMap<string, Stage> = new Map([
  // A request, its fare and its payment come before any courier is involved.
  ['draft', 'registered'],
  ['quoted', 'registered'],
  ['awaitingpayment', 'registered'],
  ['paid', 'registered'],
  ['dispatching', 'registered'], // Finding a courier.
  ['courierassigned', 'registered'],
  ['pickuparrived', 'registered'], // The courier is at the sender's, before the pickup.
  ['pickedup', 'accepted'],
  ['intransit', 'in_transit'],
  ['deliveryfailed', 'failed_attempt'],
  ['returned', 'returned'],
  ['delivered', 'delivered'],
  ['completed', 'delivered'], // Delivered and closed, which the page shows as delivered.
  ['cancelled', 'exception'],
]);

export function tinikaaStage(code: string | null): Stage | undefined {
  return code ? STAGES.get(normalizeStatusWording(code).replace(/[\s_-]+/g, '')) : undefined;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => tinikaaStage(code),
  gaps: [
    { code: 'Disputed', note: 'A complaint about the delivery, which says nothing of where the parcel is.' },
  ],
};
