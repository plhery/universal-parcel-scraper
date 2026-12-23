import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { movementStage } from './stages.js';

/** The code a delivery and a return's end share: the stored scan keeps the code, not the event. */
const DELIVERED_OR_RETURNED = '9';

/**
 * What the map says about one movement: its code and wording, as the movement feed's parser reads them. Code 9
 * also closes a return at the sending branch, by an event name the stored scan does not keep, so
 * it stays open.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code && code !== DELIVERED_OR_RETURNED ? movementStage(code, wording) : undefined),
  gaps: [
    { code: DELIVERED_OR_RETURNED, note: 'Delivered, or a return received at the sending branch when its event is ShipmentReturnReceived: the stored scan does not keep the event.' },
  ],
};
