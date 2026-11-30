import type { ClassifiedWording, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/** Ward's movement wordings and its status line, without their closing period. */
const WORDINGS: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ['shipment en route or at origin facility', 'accepted'],
  ['shipment unloaded at pickup facility', 'accepted'],
  ['trailer departed', 'in_transit'],
  ['arrived at local facility', 'in_transit'],
  ['arrived at delivering facility', 'in_transit'],
  ['out for delivery', 'out_for_delivery'],
  ['delivered', 'delivered'],
  ['delivered satisfactorily', 'delivered'],
]);

// A delivery appointment set or moved: "New delivery appointment - 012225.", "Delivery appointment change - …".
const APPOINTMENT = /^(?:new delivery appointment|delivery appointment change)\b/;

const key = (wording: string): string => normalizeStatusWording(wording).replace(/\s*\.+$/, '');

/** The stage of a movement's wording or of the status line. */
export function wardStage(wording: string): ClassifiedWording | null {
  const stage = WORDINGS.get(key(wording));
  return stage ? { stage, source: 'carrier_map' } : null;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => WORDINGS.get(key(wording)),
  wholeWording: true,
  gaps: [],
  gapNote: (_code, wording) => (APPOINTMENT.test(key(wording))
    ? 'A delivery appointment, set or moved, says nothing of where the freight is and keeps the stage of the movement before it.'
    : undefined),
};
