import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

export function shipglobalUsStage(code: string | null): Stage | undefined {
  const text = code && normalizeStatusWording(code);
  // "Information Recieved" (sic): the shipment data, before the pickup. "Picked Up": the New York hub's receipt.
  return text === 'delivered' ? 'delivered' : text === 'in transit' ? 'in_transit' : text === 'picked up' ? 'accepted'
    : text === 'information received' ? 'registered' : undefined;
}

export const statusMap: CarrierStatusMap = { stage: code => shipglobalUsStage(code), gaps: [] };
