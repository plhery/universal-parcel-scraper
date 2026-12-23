import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The tracker's scan codes. Each comes with a short category (`labelShort`)
 * and a sentence that can name the sorting centre; parcels of some services
 * carry an older sentence for the same code.
 */
const CODES: Readonly<Record<string, Stage>> = {
  // Paczka w trakcie przygotowania: the sender has created the parcel.
  200: 'registered',
  // Paczka nadana: dropped off at a point.
  210: 'accepted',
  // Paczka odebrana przez kuriera: a courier collected it from the sender.
  240: 'accepted',
  // Paczka w sortowni regionalnej, at the first sorting centre and at the
  // destination's (653); Paczka w sortowni centralnej (300).
  100: 'in_transit',
  300: 'in_transit',
  653: 'in_transit',
  // Paczka w drodze do punktu odbioru: on its way to the pickup point.
  680: 'in_transit',
  // Paczka do odbioru: waiting at the pickup point.
  690: 'ready_for_pickup',
  // Paczka odebrana: the recipient collected it.
  1000: 'delivered',
  // Paczka odebrana on a customer's return: ORLEN's API lists 1200 as a collected return
  // parcel, only for returns to the sender's warehouse (ZWROT), apart from 1000.
  1200: 'returned',
  // The rest of that list. Cancelled by the sender: there is no parcel to come.
  201: 'exception',
  110: 'in_transit', 193: 'in_transit', 195: 'in_transit', 230: 'in_transit', 241: 'in_transit', 400: 'in_transit', 450: 'in_transit',
  660: 'in_transit', 665: 'in_transit', 681: 'in_transit', 700: 'in_transit',
  // Back at the depot or the sorting centre after a round that failed, which has its own code, or a wrong drop point.
  729: 'in_transit', 790: 'in_transit', 800: 'in_transit',
  // At the point, or kept at one that has room, once the recipient is told by SMS as well.
  691: 'ready_for_pickup', 695: 'ready_for_pickup', 696: 'ready_for_pickup',
  // The round failed, or the point did not get the parcel.
  677: 'failed_attempt', 739: 'failed_attempt',
  // Missed by the courier, not collected in time, on its way back to the sender, destroyed or lost.
  679: 'exception', 708: 'exception', 709: 'exception', 900: 'exception', 999: 'exception',
  // The sender has the parcel back.
  1100: 'returned', 1220: 'returned',
};

const MOVES_NOTHING: Readonly<Record<string, string>> = {
  749: 'A claim about the parcel, not a scan of it: the scan before it stays current.',
  888: 'The parcel archived in the system: the scan before it stays current.',
};

/** Whether a scan is a note about the parcel, so it never decides the current status. */
export const movesNothing = (code: string): boolean => Object.hasOwn(MOVES_NOTHING, code);

/** Whether a scan sends the parcel back: not collected in time, or on its way back. Its sender then collects it under the recipient's code. */
export const startsOrlenReturn = (code: string): boolean => code === '709' || code === '900';

/**
 * A parcel ORLEN hands to another country's carrier gets code 690 and its
 * "ready for pickup" category, but its sentence says the parcel left with the
 * other carrier, only that it is in another country ("Paczka w innym
 * kraju"), or that the transport to the destination country Vinted organises
 * has started and ORLEN has finished with it: it is in transit, not waiting
 * at a point.
 */
const HANDOFF = /^(?:paczka (?:przekazana do przewoźnika )?w innym kraju|rozpoczął się transport do kraju docelowego)\b/;

/** The stage of one scan from its code, or from its wording where the code's category does not fit it. */
export function orlenPaczkaStage(code: string, wording: string): Stage | undefined {
  if (HANDOFF.test(normalizeStatusWording(wording))) return 'in_transit';
  return Object.hasOwn(CODES, code) ? CODES[code] : undefined;
}

/** Every scan carries a code; wording alone gets nothing. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => code === null ? undefined : orlenPaczkaStage(code, wording),
  gaps: Object.entries(MOVES_NOTHING).map(([code, note]) => ({ code, note })),
};
