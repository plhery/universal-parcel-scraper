import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

const stages = new Map<string, Stage>([
  ['delivered', 'delivered'],
  ['out for delivery', 'out_for_delivery'],
  ['attempted delivery', 'failed_attempt'],
  ['parcel in transit back to sender', 'exception'],
  ['parcel processing at final carrier hub', 'in_transit'],
  ['in transit to local carrier', 'in_transit'],
  ['parcel to be delivered by local carrier', 'in_transit'],
  ['parcel cleared by customs', 'in_transit'],
  ['parcel processed', 'in_transit'],
]);

/** Who signed, alone or after a delivery's wording: "Signed by Sample Person", "Delivered, signed by Sample Person". */
export const SIGNER = /[\s,;:–-]*\bsigned (?:for )?by\b\s*:?\s*(\S.*?)[.\s]*$/i;

export function apgEcommerceStage(wording: string): Stage | undefined {
  const words = wording.replace(SIGNER, '');
  return stages.get(normalizeStatusWording(!words && wording ? 'Delivered' : words));
}

/** The map reads a scan's wording, which comes without a code. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => apgEcommerceStage(wording),
  gaps: [],
};
