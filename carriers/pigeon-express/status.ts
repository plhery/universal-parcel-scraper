import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/**
 * The status codes the tracking page's icon and progress maps list, which its API documentation does not word. A
 * complaint and the recipient's redirection requests are notes on the record: they move nothing.
 */
const PAGE_CODES: ReadonlyMap<string, Stage> = new Map([
  ['shipment_redirection_requested', 'pending'],
  ['shipment_redirection_rejected', 'pending'],
  ['complaint', 'pending'],
  ['shipment_awaiting_courier_pickup', 'registered'],
  ['shipment_accepted_by_courier', 'accepted'],
  ['shipment_left_in_locker', 'accepted'],
  ['shipment_in_sorting_center', 'in_transit'],
  ['shipment_in_delivery', 'out_for_delivery'],
  ['shipment_delivered_to_office', 'ready_for_pickup'],
  ['shipment_delivery_attempt_failed', 'failed_attempt'],
  ['shipment_delivery_problem', 'exception'],
  ['shipment_locker_time_expired', 'exception'],
  ['shipment_storage_expired', 'exception'],
  ['shipment_lost', 'exception'],
  ['shipment_abandoned', 'exception'],
  ['shipment_returned', 'returned'],
]);

/** Each status code's stage: the API documentation's, as statuses.json records them, then the tracking page's. */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ...PAGE_CODES,
  ...statuses.entries.filter((entry) => entry.code && entry.stage).map((entry) => [entry.code, entry.stage as Stage] as const),
]);

/** The stage of a Pigeon Express status code. */
export const pigeonCodeStage = (code: string): Stage | undefined => CODES.get(code);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? pigeonCodeStage(code) : undefined),
  gaps: [],
};
