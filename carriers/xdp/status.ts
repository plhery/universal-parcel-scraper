import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The tracker's status types and the stage each gives a consignment. COLLECT
 * is the collection depot taking the parcel from the sender. The app's own
 * labels name DAMAGE, CHECK ADDRESS and SERVICE FAIL as problems.
 */
const TYPES = new Map<string, Stage>([
  ['CREATE', 'registered'],
  ['COLLECT', 'accepted'],
  // The consignment put on the manifest of a crossing to Ireland, after the collection and before the delivery depot.
  ['IRISH MANIFEST', 'in_transit'],
  ['NEXT STOP', 'out_for_delivery'],
  ['DELIVERED', 'delivered'],
  ['EXCEPTION', 'exception'],
  ['DAMAGE', 'exception'],
  ['CHECK ADDRESS', 'exception'],
  ['SERVICE FAIL', 'exception'],
]);

/**
 * DELIVERY covers the delivery depot's work, so its wording decides: XDP's
 * own tracking page counts a parcel out for delivery from the scheduled round,
 * or the round written "Out for Delivery", and the depot scan and the van
 * allocation before it as being prepared.
 */
function deliveryStage(wording: string): Stage | undefined {
  if (/^(?:scheduled for delivery\b|out for delivery$)/i.test(wording)) return 'out_for_delivery';
  if (/^(?:at delivery depot|allocated to delivery vehicle\b)/i.test(wording)) return 'in_transit';
  return undefined;
}

/** PRINT, a label printed for the consignment, moves nothing. */
const GAPS = [{ code: 'PRINT', note: 'A label printed for the consignment, with its order or a return; it moves nothing.' }];

// Messages XDP sent the recipient or the sender, a failed service's e-mail among them (SERVICE FAIL MESSAGE).
const MESSAGE = /(?:^|\s)(?:EMAIL|SMS|MESSAGE)$|\bMESSAGE SENT$/;

/** Whether a status type is a message XDP sent the recipient or the sender, which the adapter leaves out. */
export const isXdpMessage = (type: string): boolean => MESSAGE.test(type);

// The driver found nobody and left a card, at the end of the round.
const CARDED = /^carded$/i;

/** The stage a status type and its wording give a consignment on its way to the recipient, if any. */
export function xdpStage(type: string, wording: string): Stage | undefined {
  if (type === 'DELIVERY') return deliveryStage(wording);
  if (type === 'EXCEPTION' && CARDED.test(wording.trim())) return 'failed_attempt';
  return TYPES.get(type);
}

/**
 * After a return label, the adapter files every later scan as the return leg;
 * the map answers for a parcel on its way to the recipient.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? xdpStage(code, wording) : undefined),
  gaps: GAPS,
  gapNote: (code) => (code && isXdpMessage(code)
    ? 'A message XDP sent the recipient or the sender, which a relayed history can keep; the adapter leaves it out, and it moves nothing.' : undefined),
};
