import type { CarrierEvent } from '../../core/result/index.js';
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import type { CarrierStatusMap, IntentionalStatusGap } from '../../core/status/statusMap.js';

/**
 * SPX's tracking codes, as the order lookup of its trackers in Indonesia,
 * Malaysia, Singapore, Thailand and Vietnam gives them. Only codes seen in those replies
 * are mapped, and a network changes the few it reads differently. A failed
 * pickup leaves the parcel with its seller, export and import clearance are
 * transit milestones, assigning a driver is not yet a delivery round, and a
 * return is an exception until the parcel is back with its seller.
 */
export const SPX_CODES: ReadonlyMap<string, Stage> = new Map([
  ['A000', 'registered'], // Shopee created the tracking number.
  ['F000', 'registered'], // The seller is preparing the parcel.
  ['F001', 'registered'], // A pickup at the seller that collected nothing.
  ['F004', 'registered'], // A driver is assigned to the pickup.
  ['F049', 'registered'], // The seller entered another carrier's number for the parcel.
  ['F050', 'registered'], // A pickup that failed and is to be arranged again.
  ['F096', 'accepted'], // Dropped off by a seller abroad.
  ['F098', 'accepted'], // Dropped off at a drop-off point.
  ['F099', 'accepted'], // Shipped by a seller abroad, in F096's words.
  ['F100', 'accepted'], // Collected from the seller.
  ['F101', 'in_transit'], // An order for a parcel SPX already moved ahead of it.
  ['F106', 'accepted'], // Packed by the driver at the seller's.
  ['F110', 'in_transit'], ['F199', 'in_transit'], // On the way to SPX's warehouse abroad.
  ['F164', 'in_transit'], ['F166', 'in_transit'], // In and out of a sorting centre in the seller's country.
  ['F200', 'in_transit'], ['F206', 'in_transit'], ['F210', 'in_transit'], ['F219', 'in_transit'], ['F230', 'in_transit'], ['F239', 'in_transit'],
  ['F299', 'in_transit'], // Warehouse abroad.
  ['F300', 'in_transit'], // With the forwarder.
  ['F339', 'in_transit'], ['F341', 'in_transit'], ['F360', 'in_transit'], ['F399', 'in_transit'], // Clearance, departure and arrival.
  ['F419', 'in_transit'], ['F420', 'in_transit'], // Handed to the domestic network.
  ['F430', 'in_transit'], ['F440', 'in_transit'], ['F441', 'in_transit'], ['F445', 'in_transit'], ['F450', 'in_transit'], // First-mile hub.
  ['F510', 'in_transit'], ['F515', 'in_transit'], ['F540', 'in_transit'], ['F541', 'in_transit'], // Sorting centre.
  ['F550', 'in_transit'], ['F580', 'in_transit'], // Line haul.
  ['A103', 'in_transit'], // A notice that the parcel is still on its way, late or not.
  ['A104', 'in_transit'], // The same notice between the scans of a return.
  ['F585', 'exception'], // Stopped on its way at SPX's request; a return follows.
  ['F586', 'exception'], // Cancelled, the delivery window passed.
  ['F500', 'in_transit'], // Arrived at a hub.
  ['F596', 'in_transit'], ['F598', 'in_transit'], ['F599', 'in_transit'], // Delivery hub.
  ['F600', 'out_for_delivery'],
  ['F606', 'out_for_delivery'], // On the way to a self-collection point.
  ['F601', 'ready_for_pickup'], // At the point where the recipient collects it.
  ['F650', 'failed_attempt'],
  ['F668', 'exception'], // The delivery window passed: the parcel will go back.
  ['F671', 'exception'], ['F672', 'exception'], ['F673', 'exception'], ['F674', 'exception'], ['F677', 'exception'], ['F680', 'exception'], // On the way back.
  ['F699', 'exception'], // The return to the seller has stalled.
  ['F950', 'exception'], // The pickup was cancelled before SPX had the parcel.
  ['F969', 'exception'], // Declared lost.
  ['F980', 'delivered'],
  ['F999', 'returned'], // Back with the seller.
]);

// The delivery hub taking a parcel back in after a round that did not reach it, under the code of its arrival there (F599).
const REATTEMPT = /^sorry, we will re-attempt the delivery\b/i;

/** The codes of a parcel on its way back to the seller, and of one back there. */
export const SPX_RETURN_CODES: ReadonlySet<string> = new Set(['F668', 'F671', 'F672', 'F673', 'F674', 'F677', 'F680', 'F699', 'F999']);

// The parcel at the recipient's door or pickup point: what came before it since a return began was the way out again.
const AT_RECIPIENT: ReadonlySet<string | undefined> = new Set<Stage>(['out_for_delivery', 'ready_for_pickup', 'failed_attempt', 'delivered']);

/**
 * Put the scans of a return, newest first in `events`, on the return leg. Between its return codes a parcel gives the
 * same transit scans as on the way out ("A104", "F510"): they are the return's too, unless a delivery round follows
 * them before the next return code. `returns` says which scans are a return's, by SPX's code unless given.
 */
export function markSpxReturn(events: readonly CarrierEvent[],
  returns: (event: CarrierEvent) => boolean = (event) => SPX_RETURN_CODES.has(event.provider_code ?? '')): void {
  const mark = (event: CarrierEvent) => Object.assign(event,
    { ...(event.stage ? { stage: returnLegStage(event.stage as Stage) } : {}), provider_leg: 'return' });
  let returning = false;
  let since: CarrierEvent[] = [];
  for (const event of [...events].reverse()) {
    if (returns(event)) {
      [...since, event].forEach(mark);
      returning = true;
      since = [];
    } else if (AT_RECIPIENT.has(event.stage)) {
      returning = false;
      since = [];
    } else if (returning) since.push(event);
  }
  since.forEach(mark);
}

/**
 * The rows SPX flags hidden that its trackers still read; every network's page leaves out all
 * of them. Most are SPX's bookkeeping: the number's creation, a driver assigned, packing,
 * relabelling, loading a truck minutes before the departure the page shows. These are
 * milestones no shown row stands for: a pickup that collected nothing or was cancelled, import
 * clearance, the arrival at the last-mile hub, and the way back of a return, which a page shows
 * only once the seller is about to get the parcel.
 */
export const SPX_HIDDEN_MILESTONES: ReadonlySet<string> = new Set(['F001', 'F370', 'F599', 'F671', 'F677', 'F950']);

/** Whether a row the page leaves out is one of SPX's milestones. */
export function isSpxHiddenMilestone(row: Record<string, unknown>): boolean {
  return typeof row.tracking_code === 'string' && SPX_HIDDEN_MILESTONES.has(row.tracking_code.trim().toUpperCase());
}

/** A network's status map, and the stage it gives one scan of its replies. */
export interface SpxStatusMap extends CarrierStatusMap {
  /** The stage the map gives a code. */
  readonly mapped: (code: string) => Stage | undefined;
  /** A scan's stage: its code, else the shared wording rules unless the code is a gap, else nothing. */
  readonly classify: (code: string, wording: string) => ClassifiedWording | null;
}

/** A status map that reads codes, and the wording of a round the delivery hub ends, with the codes it leaves without a stage on purpose. */
export function spxStatusMap(codes: ReadonlyMap<string, Stage>, gaps: readonly (IntentionalStatusGap & { code: string })[] = []): SpxStatusMap {
  const unstaged = new Set(gaps.map((gap) => gap.code));
  const mapped = (code: string) => codes.get(code);
  const staged = (code: string, wording: string) => (code === 'F599' && REATTEMPT.test(wording) ? 'failed_attempt' : mapped(code));
  return {
    stage: (code, wording) => (code ? staged(code, wording) : undefined),
    gaps,
    mapped,
    classify: (code, wording) => {
      const stage = staged(code, wording);
      if (stage) return { stage, source: 'carrier_map' };
      if (unstaged.has(code)) return null;
      const worded = classifyWording(wording, 'in_transit');
      return worded.source === 'none' ? null : worded;
    },
  };
}
