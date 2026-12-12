import type { Stage } from '../../core/status/index.js';

/** The stage of a tracking reply's status code. */
export const STAGES: Readonly<Record<string, Stage>> = {
  '1': 'registered', '2': 'exception', '4': 'in_transit', '41': 'in_transit', '5': 'in_transit', '6': 'in_transit',
  '7': 'ready_for_pickup', '8': 'ready_for_pickup', '9': 'delivered', '10': 'delivered', '11': 'delivered',
  '14': 'in_transit', '101': 'out_for_delivery', '102': 'exception', '103': 'exception', '104': 'in_transit',
  '105': 'exception', '106': 'delivered', '108': 'exception',
};
/** The movement feed's codes add acceptance, the legs abroad and customs. */
const MOVEMENT_STAGES: Readonly<Record<string, Stage>> = {
  ...STAGES, '4': 'accepted', '80': 'in_transit', '81': 'in_transit',
  '112': 'in_transit', '115': 'customs', '119': 'customs', '120': 'in_transit', '121': 'in_transit', '122': 'in_transit',
  '199': 'customs',
};
/** A movement code's stage, unless its event names a return. */
export function movementStage(code: string): Stage | undefined {
  return Object.hasOwn(MOVEMENT_STAGES, code) ? MOVEMENT_STAGES[code] : undefined;
}
