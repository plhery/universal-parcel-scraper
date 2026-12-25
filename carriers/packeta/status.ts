/**
 * Packeta status vocabulary.
 *
 * Two independent maps, because Packeta reports status twice:
 * - `packetStatusId` on the parcel, a closed numeric vocabulary. An unmapped id
 *   is schema drift, so the result reports `unknown` rather than guessing.
 * - The event sentences in `trackingDetails[].text`. There is no per-event
 *   code; the request pins the locale to English and real parcels confirmed
 *   these sentences are canned templates, so fixed substring matching is safe.
 *   An unrecognized sentence keeps no stage: the sync classifies it and records
 *   where the final stage came from.
 *
 * Provenance: derived from the prior-art client
 * https://github.com/ha-parcel-integrations/ha-packeta (MIT), and from the id
 * names the public tracking page's own script declares (read 2026-10-09).
 * `packetStatusId` "1" (waiting for the hand-over), "3" (delivered), "4" (cancelled),
 * "5" (returned to sender) and "21" are live-confirmed; the other ids are reconstructed. The script also
 * names SENT_BY_MAIL, TO_BE_SENT_BY_MAIL and PROBLEMATIC_CAPTURE, left unmapped
 * because their names do not say where the parcel is. The event sentences were
 * confirmed live on 2026-08-19 against real delivered parcels (values
 * fictionalized in that project's fixtures); the return's sentence on 2026-10-09.
 */
import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const RETURNED: ClassifiedStatus = { status: 'exception', stage: 'returned' };
const EXCEPTION: ClassifiedStatus = { status: 'exception', stage: 'exception' };

const PACKET_STATUS: Record<string, ClassifiedStatus> = {
  // TO_BE_PROCESSED
  '997': { status: 'pending', stage: 'registered' },
  // WAITING_FOR_DELIVERY, the first step of the page's progress rail, before ON_THE_WAY: the
  // sender has yet to hand the parcel over (live wording "We are waiting for the package handover").
  '1': { status: 'pending', stage: 'registered' },
  // ON_THE_WAY
  '31': { status: 'in_transit', stage: 'in_transit' },
  // READY_FOR_PICKUP
  '2': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // READY_LAST_DAY: the last day it waits at the point
  '996': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // ISSUED_AND_ACCOUNTED (live-confirmed delivered wording:
  // "The package has been delivered")
  '3': { status: 'delivered', stage: 'delivered' },
  // CANCELLED
  '4': EXCEPTION,
  // RETURNED_AND_ACCOUNTED (live wording "Returned to sender")
  '5': RETURNED,
  // RETURN, on the way back: the sender has it only at 5.
  '20': EXCEPTION,
  // TO_BE_RETURNED
  '998': EXCEPTION,
  // Named LOST_OR_UNKNOWN in the page's script, but worded "Return (on the way
  // back)" live.
  '21': EXCEPTION,
  // CLOSED_BY_PROTOCOL
  '22': EXCEPTION,
  // LONG_TERM_RETURN
  '24': EXCEPTION,
  // TO_BE_DISPOSED
  '33': EXCEPTION,
};

/** The ids of a parcel on its way back to its sender, or there. */
const RETURNS: ReadonlySet<string> = new Set(['5', '20', '21', '24', '998']);
export const isPacketaReturn = (code: string): boolean => RETURNS.has(code);

/** Whether a parcel with this id goes to its point no more: on its way back, cancelled, closed or to be disposed of. */
export const leftPacketaPoint = (code: string): boolean => RETURNS.has(code) || ['4', '22', '33'].includes(code);

const EVENT_TEXT_STAGES: Array<[substring: string, stage: Stage]> = [
  ['aware of your parcel and are waiting for the sender', 'registered'],
  ['assigned a tracking number', 'registered'],
  ['awaiting consignment by the sender', 'registered'],
  // A parcel a buyer sends back to the shop, or one the sender cancels: Packeta does not have it yet.
  ['once we receive it, we will be returning it to the sender', 'registered'],
  // Packeta taking the parcel in, at the point the sender dropped it at or at the depot a courier brought it to.
  ['successfully received the parcel for transport', 'accepted'],
  ['on its way to the depot', 'in_transit'],
  ['arrived at the depot', 'in_transit'],
  ['arrived at the micro-depot', 'in_transit'],
  ['has been handed over to the carrier', 'in_transit'],
  // The point a parcel reached without waiting there for its recipient, such as the sender's on the way back.
  ['package has arrived at', 'in_transit'],
  // The depot preparing the received parcel for its trip to the pickup point or Z-BOX the sentence names.
  ['we are now preparing your parcel for the journey to', 'in_transit'],
  // The Z-BOX the parcel was going to is full, so Packeta sends it to another one it names.
  ['z-box is full. we will deliver the parcel to', 'in_transit'],
  // The recipient moved the parcel to another pickup point or Z-BOX, which the sentence names: it travels on there.
  ['you have redirected your parcel from the original location', 'in_transit'],
  ['on its way to you', 'out_for_delivery'],
  ['ready for pickup', 'ready_for_pickup'],
  // The round that found nobody, with its rank: "The first delivery attempt was made".
  ['delivery attempt was made', 'failed_attempt'],
  ['the parcel is with you', 'delivered'],
  // Packeta's status list calls it a packet under investigation: a parcel looked for, not a round.
  ['investigating the status of the parcel', 'exception'],
  ['we were unable to deliver the parcel to your z-box', 'failed_attempt'],
  ['you did not collect the parcel within the storage period', 'exception'],
  ['delivery has been cancelled', 'exception'],
  ['returned the parcel back to the sender', 'returned'],
];

/**
 * Whether a sentence is "Awaiting consignment by the sender.", which Packeta writes at the same
 * instant as "We are aware of your parcel and are waiting for the sender…": one registration in two lines.
 */
export const restatesRegistration = (description?: string): boolean => /^awaiting consignment by the sender\.?$/i.test(description?.trim() ?? '');

/** Whether a sentence says an uncollected parcel goes back to its sender: the scans after it are the way back. */
export const startsReturn = (description?: string): boolean => /^you did not collect the parcel\b[^.]*\breturn it to the sender\b/i.test(description ?? '');

/** Notices that move nothing. The partner's number comes again with its hand-over. */
const NOTICES: ReadonlyArray<readonly [pattern: RegExp, note: string]> = [
  [/^carrier tracking code added: /, "The delivery partner's number, before the hand-over that names it again; the parcel has not moved."],
  [/^customer was informed about the actual parcel status/, "Packeta's own message to the recipient about a claim; the parcel has not moved."],
];

/** The stage and status for a `packetStatusId`, or undefined when unmapped. */
export function classifyPacketaStatus(code: string): ClassifiedStatus | undefined {
  return PACKET_STATUS[code];
}

/** The stage for one canned English event sentence, or null when unrecognized. */
export function packetaEventStage(rawDescription: string): Stage | null {
  const value = rawDescription.toLocaleLowerCase('en-US');
  for (const [substring, stage] of EVENT_TEXT_STAGES) {
    if (value.includes(substring)) return stage;
  }
  return null;
}

/**
 * What the map says about one scan: its sentence, the only key a scan has. The
 * parcel's `packetStatusId` stages the parcel, never a scan.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => packetaEventStage(wording) ?? undefined,
  gaps: [],
  gapNote: (_code, wording) => NOTICES.find(([pattern]) => pattern.test(wording))?.[1],
};
