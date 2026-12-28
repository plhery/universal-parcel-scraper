import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The tracker's scan codes, from its Código column. Only codes seen on the
 * page are mapped; another code falls to the wording rules.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['ORDER_CREATED', 'registered'], // The order's data, before DPD has the parcel.
  ['007', 'accepted'], // The sender dropped the parcel at a pickup point.
  ['012', 'in_transit'], // The pickup point handed the parcel to DPD.
  // Collected by the courier; after an earlier movement, as at the pickup point
  // the sender dropped it at, a hand-over in transit.
  ['COL', 'accepted'],
  ['INB', 'in_transit'], // Scanned in at a depot on the way.
  ['HUB', 'in_transit'],
  ['226', 'in_transit'], // Left the mainland for the Azores or Madeira.
  ['PEC', 'in_transit'], // Scanned in at the depot before delivery.
  ['402', 'in_transit'], // Back at the depot to go out again.
  ['403', 'in_transit'], // Back at the depot after a failed attempt, not a return to the sender.
  ['410', 'in_transit'], // Held at the depot.
  ['723', 'in_transit'], // The sender corrected the address after a failed attempt.
  ['509', 'in_transit'], // The delivery moved to another day after the round went out.
  ['712', 'in_transit'], // The delivery brought forward; the delivery window message follows.
  ['526', 'in_transit'], // Rerouted to a pickup point after the recipient was not in.
  ['OFD', 'out_for_delivery'],
  // The driver left the parcel at a pickup point or locker, and the point took it in.
  ['001', 'ready_for_pickup'],
  ['002', 'ready_for_pickup'],
  ['500', 'failed_attempt'], // The address is wrong or unknown.
  ['501', 'failed_attempt'], // The address is incomplete or unreadable.
  ['506', 'failed_attempt'], // The recipient was not in.
  ['508', 'failed_attempt'], // The recipient was closed for holidays.
  ['510', 'failed_attempt'], // Not delivered on the round for a reason of DPD's own, back at the depot to go out again.
  ['515', 'failed_attempt'], // The same words with a breakdown or damage ("AVARIA") as the reason.
  ['521', 'failed_attempt'], // The locker or pickup point was full.
  // Nobody collected the parcel in time, and a return to the sender ordered:
  // delivery stops, and the parcel has not reached the sender yet.
  ['008', 'exception'],
  ['424', 'exception'],
  // An operational problem of DPD's own at the depot days after its intake (411), at the intake (413), at the depot after
  // a round the recipient missed (419) or at a hub (420), worded "ANOMALIA OPERACIONAL":
  // the parcel stops there until DPD resolves it, and later scans show it moving on. On the round it is 510.
  ['411', 'exception'],
  ['413', 'exception'],
  ['419', 'exception'],
  ['420', 'exception'],
  ['401', 'exception'], // Held at the depot: the address, as its postcode, is wrong. The recipient's correction (743) follows.
  ['226', 'in_transit'], // Left the mainland for the Azores or Madeira.
  ['412', 'exception'], // Found damaged at the depot, which holds it (410).
  // Back with the sender, unless later scans still move the parcel: the parser
  // then reads the return under way.
  ['611', 'returned'],
  ['POD', 'delivered'],
]);

/** A courier's collection: it accepts the parcel, unless an earlier scan already did or moved it. */
export const DPD_PT_COLLECTION = 'COL';
/** The pickup point handed the parcel to DPD: it accepts the parcel when no scan before it did. */
export const DPD_PT_POINT_HANDOVER = '012';
/** The proof of delivery. After a return to the sender is ordered, it is the delivery back to the sender. */
export const DPD_PT_DELIVERY = 'POD';
/** The return to the sender, ordered. */
export const DPD_PT_RETURN = '424';
/** The parcel sent back to the sender; a return under way while later scans still move it. */
export const DPD_PT_RETURNED = '611';
/** The pickup point's own scan; its comment names the point. */
export const DPD_PT_POINT_RECEIPT = '002';
/** The message giving the recipient the delivery's hour on its day; the comment column holds the window. */
export const DPD_PT_WINDOW = '706';
/** The message naming the expected delivery day, which its comment holds as YYYYMMDD. */
export const DPD_PT_EXPECTED_DAY = '700';
/** The rows that leave the expected day standing: DPD's other messages, and the depots' and hubs' scans before the round. */
export const DPD_PT_BEFORE_ROUND: ReadonlySet<string> = new Set(['706', '709', 'INB', 'HUB', 'PEC']);
/** The scans made at a depot or a hub, the round's own included, which the courier starts by loading the van there. */
export const DPD_PT_AT_DEPOT: ReadonlySet<string> = new Set(['INB', 'HUB', 'PEC', 'OFD', '402', '403', '410', '411', '413', '419', '420']);
/** The notice that DPD set an expected delivery day, dated then and naming no day: the history leaves it out. */
export const DPD_PT_FORECAST = '714';

// Messages to the recipient and requests for a new delivery or address: no
// movement, so the parcel keeps its stage.
const NOTICES: ReadonlyMap<string, string> = new Map([
  ['700', "DPD's interactive message naming the expected delivery day, the evening after the depot scan; it moves nothing."],
  ['706', 'A message giving the recipient a delivery window; it moves nothing.'],
  ['709', 'A message telling the recipient of the next delivery; it moves nothing.'],
  ['714', 'DPD set an expected delivery day, which the row does not name; the history leaves it out and it moves nothing.'],
  ['741', 'A request for a new delivery; the scans after it show what happened.'],
  ['743', 'A request to change the address; the scans after it show what happened.'],
  ['733', 'The recipient asked for another address, which can come while the parcel is out for delivery; the scans after it show what happened.'],
  ['523', 'The delivery PIN given at the door did not match, recorded on the round a minute before or at the minute of the proof of delivery; it moves nothing, and the scans after it show what happened.'],
]);

/** The stage DPD Portugal's code gives a scan, if any, read without the scans before it. */
export function dpdPtMappedStage(code: string): Stage | undefined {
  return CODES.get(code.toUpperCase());
}

export function isDpdPtNotice(code: string): boolean {
  return NOTICES.has(code.toUpperCase());
}

/** A scan's stage: its code, else the shared wording rules, else nothing. */
export function dpdPtStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = dpdPtMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (isDpdPtNotice(code)) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

// A collection, a point's hand-over and a proof of delivery take their stage from
// the scans before them, and a parcel sent back from the scans after it.
const IN_CONTEXT = new Set([DPD_PT_COLLECTION, DPD_PT_POINT_HANDOVER, DPD_PT_DELIVERY, DPD_PT_RETURNED]);

/**
 * What the map says about one scan. It does not know the stage of a scan that
 * takes it from the scans around it; notices are left without a stage on purpose.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code) => code && !IN_CONTEXT.has(code) ? dpdPtMappedStage(code) : undefined,
  gaps: [...NOTICES].map(([code, note]) => ({ code, note })),
  gapNote: (code) => code && IN_CONTEXT.has(code.toUpperCase())
    ? 'Its stage comes from the scans around it: the recipient, the pickup point or the sender took the parcel.' : undefined,
};
