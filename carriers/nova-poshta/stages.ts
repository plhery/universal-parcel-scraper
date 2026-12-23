import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';

/** The stage of a tracking reply's status code, by the list in Nova Poshta's API reference. */
export const STAGES: Readonly<Record<string, Stage>> = {
  '1': 'registered', '2': 'exception', '4': 'in_transit', '41': 'in_transit', '5': 'in_transit', '6': 'in_transit',
  '7': 'ready_for_pickup', '8': 'ready_for_pickup', '9': 'delivered', '10': 'delivered', '11': 'delivered',
  '12': 'registered', '14': 'in_transit', '101': 'out_for_delivery', '102': 'exception', '103': 'exception', '104': 'in_transit',
  '105': 'exception', '106': 'delivered', '108': 'exception',
  '111': 'failed_attempt', '112': 'in_transit',
};
/** The movement feed's codes add acceptance, the legs abroad and customs. */
const MOVEMENT_STAGES: Readonly<Record<string, Stage>> = {
  ...STAGES, '4': 'accepted', '80': 'in_transit', '81': 'in_transit',
  '115': 'customs', '119': 'customs', '120': 'in_transit', '121': 'in_transit', '122': 'in_transit',
  '197': 'customs', '199': 'customs',
};
/** Code 5 covers every departure and arrival on the way, and this wording: the courier collected the parcel at the sender's door, before its first depot. */
const COLLECTED = 'the courier picked up the parcel';
/** The stage of a movement's code and wording, unless its event names a return. */
export function movementStage(code: string, wording: string): Stage | undefined {
  if (code === '5' && normalizeStatusWording(wording) === COLLECTED) return 'accepted';
  return Object.hasOwn(MOVEMENT_STAGES, code) ? MOVEMENT_STAGES[code] : undefined;
}
