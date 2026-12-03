import type { ClassifiedWording, Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Magnum's TruckMate status codes, as its quick track's status history gives them
 * (`STATUS_CODE`, with `SHORT_DESCRIPTION`). A connecting line's hand-over or the
 * freight on Magnum's dock starts the trip; the truck's arrival at the consignee
 * starts the delivery, and the trip is done a second after it.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['ENTRY', 'registered'], // FREIGHT BILL ENTERED
  ['AVAIL', 'registered'], // AVAILABLE: the order can be dispatched for its pickup.
  ['PICKCL', 'accepted'], // PICK UP FROM A CONNECTING LINE
  ['DOCKED', 'in_transit'], // DOCKED FOR MANIFESTING, at a terminal
  ['LOADINGMAN', 'in_transit'], // MANIFESTING THE TRAILER
  ['LOADEDTOGO', 'in_transit'], // TRAILER NOW LOADED TO GO
  ['LHDISP', 'in_transit'], // LINEHAUL DISPATCH
  ['TERMINAL', 'in_transit'], // TERMINAL SWITCH
  ['PENDAPPT2', 'in_transit'], // PENDING APPTMENT DOCKS ORDER: on the dock until a delivery appointment.
  ['ARRCONS', 'out_for_delivery'], // ARRIVE CONSIGNEE
  ['ATMPTDLVRY', 'failed_attempt'], // ATTEMPTED DELIVERY
  ['DELVD', 'delivered'], // DELIVERED
  ['COMPLETE', 'delivered'], // THE TRIP IS DONE, a second after the delivery
  ['CANCL', 'exception'], // CANCELLED: the freight will not move under the bill.
]);

/**
 * The back office's rows, which the adapter drops: the bill's audit, its approval
 * for billing and its billing, written days or weeks after the delivery.
 */
export const BACK_OFFICE_CODES: ReadonlySet<string> = new Set(['AAUDITED', 'APPRVD', 'BILLD']);

const codeKey = (code: string): string => code.trim().toUpperCase();

/** A status code's stage, or null. */
export function magnumStage(code: string): ClassifiedWording | null {
  const stage = CODES.get(codeKey(code));
  return stage ? { stage, source: 'carrier_map' } : null;
}

const backOffice = 'A back-office row written after the trip, which the adapter drops: it says nothing of the freight.';

export const statusMap: CarrierStatusMap = {
  codeKey,
  stage: (code) => (code ? CODES.get(codeKey(code)) : undefined),
  gaps: [
    { code: 'ASSGN', note: 'An assignment to a trip, the pickup’s or the delivery’s; it does not move the freight.' },
    { code: 'LOSENT', note: 'A load offer sent to a truck, for the pickup or the delivery; it does not move the freight.' },
    { code: 'DISP', note: 'A dispatch can be the pickup’s or the delivery’s.' },
    { code: 'EDLAPPT', note: 'The earliest delivery appointment says when the freight will be delivered, not where it is.' },
    { code: 'LDLAPPT', note: 'The latest delivery appointment says when the freight will be delivered, not where it is.' },
    { code: 'DLAPTENTRY', note: 'The entry of a delivery appointment says when the freight will be delivered, not where it is.' },
    ...[...BACK_OFFICE_CODES].map((code) => ({ code, note: backOffice })),
  ],
};
