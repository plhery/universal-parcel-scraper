/**
 * BFT Logistik's shipment statuses. The tracking page fills its progress rail up to the shipment's
 * `deliveryStatus`, 1 to 5, with a Danish label per box; the portal's order list marks status 6 as a
 * cancelled order. The scans are free text without codes.
 */
import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.stage)
  .map((entry) => [entry.code, entry.stage as Stage]));

/** The stage of a shipment's `deliveryStatus`, or undefined for a status the page does not name. */
export const bftDeliveryStage = (code: string): Stage | undefined => CODES.get(code);

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? bftDeliveryStage(code) : undefined),
  gaps: [],
};
