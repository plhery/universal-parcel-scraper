import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * GLS Netherlands' scans carry GLS's event number and the reason that comes
 * with it, written here as `event/reason`, and the wording in the language
 * asked for. The numbers stage a scan; a reason not listed takes its event's
 * stage. They are the GLS group's, whose meanings GLS Poland publishes.
 */
const EVENTS: ReadonlyMap<number, Stage> = new Map<number, Stage>([
  [0, 'accepted'],
  [1, 'in_transit'],
  [2, 'in_transit'],
  [3, 'delivered'],
  [4, 'failed_attempt'],
  // Sent back to the sender, whom no event says it reached.
  [5, 'exception'],
  // Sent on to the address asked for.
  [6, 'in_transit'],
  // Disposed of, at the sender's or customs' request.
  [7, 'exception'],
  // Kept in the parcel centre.
  [8, 'in_transit'],
  [11, 'out_for_delivery'],
  // The customs documents, the clearance's delays with their reasons, and the release.
  [13, 'customs'],
  [14, 'customs'],
  [15, 'in_transit'],
  // The label for a collection.
  [16, 'registered'],
  // The parcel was collected from the sender.
  [17, 'accepted'],
  // A collection that did not happen or was called off: GLS never had the parcel.
  ...[18, 19, 20, 31, 82, 83].map((event) => [event, 'exception'] as const),
  // Back at the depot undelivered, with the attempt's reason; it goes out again or waits for an instruction.
  [35, 'failed_attempt'],
  // The parcel's data deleted.
  [43, 'exception'],
  // A check or registration scan in GLS's network.
  [46, 'in_transit'],
  // Loaded by the sender, and back from customs.
  [67, 'in_transit'],
  [71, 'in_transit'],
  // A new label stuck on in a depot.
  [72, 'in_transit'],
  // Collected from the sender by GLS.
  [81, 'accepted'],
]);

const REASONS: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  // The sender's data reached GLS; GLS does not have the parcel yet.
  ['0/100', 'registered'],
  ['0/1480', 'registered'],
  // Sorted on arrival as a small business parcel.
  ['0/29', 'in_transit'],
  // GLS took the parcel from the ParcelShop the sender left it at.
  ['1/124', 'accepted'],
  // The sender left the parcel at a ParcelShop.
  ['2/1241', 'accepted'],
  // Handed to a ParcelShop or put in a locker for the recipient to collect.
  ['3/124', 'ready_for_pickup'],
  ['3/872', 'ready_for_pickup'],
  ['3/896', 'ready_for_pickup'],
  // Handed to a post office, which keeps it for the recipient, or to a partner that delivers it; and customs papers.
  ['3/142', 'ready_for_pickup'],
  ['3/79', 'in_transit'],
  ['3/131', 'customs'],
  // Refused in the ParcelShop, by the recipient.
  ...['4/126', '8/126', '35/126'].map((code) => [code, 'exception'] as const),
  // Kept in the parcel centre before any round, for something the delivery lacks or a parcel GLS does not take.
  ...['8/32', '8/41', '8/63', '8/149', '8/152', '8/726', '8/731', '12/30', '12/69', '12/72'].map((code) => [code, 'exception'] as const),
  ['8/168', 'customs'],
  ['8/489', 'failed_attempt'],
  // Kept in the parcel centre for the recipient to collect, or for the day agreed.
  ...['8/83', '12/83', '35/83'].map((code) => [code, 'ready_for_pickup'] as const),
  ['35/80', 'in_transit'],
  // The driver's order to collect a parcel from its sender.
  ['11/256', 'registered'],
  // The one event of a same-day delivery that is a round.
  ['941/480', 'failed_attempt'],
]);

/** Reasons that make a notice of an event with a stage: a changed delivery option, saved. */
const NOTICE_REASONS: ReadonlySet<string> = new Set(['6/211', '35/211']);

/**
 * The ParcelShop arrival: the sender's drop-off before GLS has the parcel,
 * the recipient's pickup point after delivery. The scan's own state says
 * which.
 */
export const PARCELSHOP_ARRIVAL = '2/124';
/** A scan's `state` once GLS delivered the parcel, to the door, a ParcelShop or a locker. */
export const DELIVERED_STATE = 4;

/** Notices that move nothing: the parcel keeps the stage of the scan before (`KEPT`). */
const NOTICES = new Map<number, string>([
  [12, 'Not taken out on a round, with the reason: a delivery planned for a later day, or the business closed.'],
  [27, 'A delivery announced for the evening or for Saturday.'],
  [33, 'An instruction from the recipient, such as to collect the parcel from a ParcelShop.'],
  [73, 'The sender paid for the label.'],
  [77, 'A request from the recipient for another delivery, or a locker booked for it.'],
  [85, 'Information from a locker, such as the parcel fitting its compartment.'],
  [90, 'GLS told the recipient the parcel is on its way.'],
  [895, 'A claim about the parcel, opened.'],
  [897, 'A claim about the parcel, settled.'],
  [941, 'A same-day delivery, ordered or not offered at the address.'],
  [951, 'An evening delivery, ordered or not offered at the address.'],
]);

const KEPT = 'It moves nothing, so the parcel keeps the stage of the scan before it.';

export const glsNlCode = (event: number, reason: number) => `${event}/${reason}`;

function parts(code: string): [number, number] | null {
  const match = /^(\d{1,4})\/(\d{1,5})$/.exec(code);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

/** The stage GLS's numbers give a scan, or undefined for a notice, the ParcelShop arrival or a number not listed. */
export function glsNlMappedStage(code: string): Stage | undefined {
  const numbers = parts(code);
  if (!numbers || code === PARCELSHOP_ARRIVAL || NOTICE_REASONS.has(code)) return undefined;
  return REASONS.get(code) ?? EVENTS.get(numbers[0]);
}

/** A scan's stage, with the ParcelShop arrival read by the scan's state. */
export function glsNlStage(code: string, state: number | null): Stage | undefined {
  if (code === PARCELSHOP_ARRIVAL) return state === DELIVERED_STATE ? 'ready_for_pickup' : state === null ? undefined : 'accepted';
  return glsNlMappedStage(code);
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code === null ? undefined : glsNlMappedStage(code)),
  gaps: [],
  gapNote: (code) => {
    const numbers = code === null ? null : parts(code);
    if (!numbers) return undefined;
    if (code === PARCELSHOP_ARRIVAL) return "The ParcelShop arrival: the sender's drop-off, or the recipient's pickup point once the scan's state is delivered.";
    const notice = NOTICE_REASONS.has(code!) ? 'A changed delivery option, saved.' : NOTICES.get(numbers[0]);
    return notice && `${notice} ${KEPT}`;
  },
};
