/**
 * InPost status vocabulary for the public inposteasy.com hub.
 *
 * Codes are `<PHASE>.<NNNN>` strings (CRE creation, FMD first mile, MMD middle
 * mile, LMD last mile, RTS return to sender, EOL end of life). The
 * cross-border vocabulary is explicitly still being observed, so an unmapped
 * code yields no stage at all: the event keeps its raw wording, the result
 * reports `unknown`, and the sync classifies and records it.
 *
 * Provenance: derived from the prior-art client
 * https://github.com/ha-parcel-integrations/ha-inpost (MIT,
 * `TRACKING_STATUS_MAP`), live-confirmed on IT/PT/GB consignments 2026-08-31.
 */
import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const TRACKING_STATUS: Record<string, ClassifiedStatus> = {
  // Creation and handover: the sender posts the parcel at a locker or pickup
  // point, or a courier collects it.
  'CRE.1001': { status: 'pending', stage: 'registered' },
  // InPost UK's notice that the parcel is on its way to InPost, before InPost or the sender's first carrier has it.
  'INF.1006': { status: 'pending', stage: 'registered' },
  'FMD.1001': { status: 'in_transit', stage: 'accepted' },
  'FMD.1002': { status: 'in_transit', stage: 'accepted' },
  // Logistics-centre movement.
  'MMD.1001': { status: 'in_transit', stage: 'in_transit' },
  'MMD.1002': { status: 'in_transit', stage: 'in_transit' },
  'MMD.1003': { status: 'in_transit', stage: 'in_transit' },
  'MMD.1004': { status: 'in_transit', stage: 'in_transit' },
  // InPost passes the parcel to a delivery partner for the next part of its journey, days after its collection.
  'HAN.1001': { status: 'in_transit', stage: 'in_transit' },
  // Last-mile, redirects and collection. LMD.1001 hands the parcel to the
  // courier for delivery, to the door or to a locker.
  'LMD.1001': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  'LMD.1002': { status: 'in_transit', stage: 'in_transit' },
  'LMD.3006': { status: 'in_transit', stage: 'in_transit' },
  // "Your parcel's too big – we will redirect it": at the depot, before a round to another place or the return.
  'LMD.9003': { status: 'in_transit', stage: 'in_transit' },
  'LMD.1004': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  'LMD.1005': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  'LMD.9001': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // InPost UK's depot holding the parcel for its recipient to collect, after a round that could not leave it.
  'LMD.3004': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  // The pickup deadline passed ("Upłynął termin odbioru"): nobody tried a delivery, and the return
  // (LMD.9014) has not started yet.
  'LMD.9002': { status: 'exception', stage: 'exception' },
  // The courier tried to deliver the parcel it was handed (LMD.1001) and could not.
  'LMD.9004': { status: 'exception', stage: 'failed_attempt' },
  // The recipient refused the parcel.
  'LMD.9006': { status: 'exception', stage: 'failed_attempt' },
  // The courier could not deliver the parcel and takes it back.
  'LMD.9015': { status: 'exception', stage: 'failed_attempt' },
  // "Delivery impossible", hours after the round left with the parcel.
  'LMD.9016': { status: 'exception', stage: 'failed_attempt' },
  // "Failed delivery attempt" on the evening of a round; the next round delivers.
  'LMD.9017': { status: 'exception', stage: 'failed_attempt' },
  // "Point full, we'll be back" after a round left with the parcel: its locker or point was full, so the courier
  // could not leave it there, and a later round tries again.
  'LMD.9022': { status: 'exception', stage: 'failed_attempt' },
  'LMD.9014': { status: 'exception', stage: 'returned' },
  // A parcel whose locker is full waits in a nearby one for the same code
  // (LMD.9012). Once that storage expires (LMD.3009), InPost takes it back to
  // the chosen locker (LMD.3005).
  'LMD.9012': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  'LMD.3009': { status: 'in_transit', stage: 'in_transit' },
  'LMD.3005': { status: 'in_transit', stage: 'in_transit' },
  // Terminal outcomes.
  'EOL.1001': { status: 'delivered', stage: 'delivered' },
  'EOL.1003': { status: 'delivered', stage: 'delivered' },
  // InPost UK's delivery to a neighbour.
  'EOL.1004': { status: 'delivered', stage: 'delivered' },
  'EOL.9001': { status: 'exception', stage: 'failed_attempt' },
  'RTS.1001': { status: 'exception', stage: 'returned' },
  'RTS.1002': { status: 'exception', stage: 'returned' },
};

/**
 * Codes that say nothing of how far the parcel got, so they keep the stage of
 * the event before it. LMD.3013 and LMD.3014 ("Paczka przekierowana") change where it goes
 * and comes straight after creation as well as later; INF.9001 ("Possible
 * delivery delay") is a notice between two moves.
 */
const STAGE_KEEPERS = new Set(['LMD.3013', 'LMD.3014', 'INF.9001']);

/** Whether an InPost hub status code keeps the stage the parcel had before it. */
export function keepsInpostStage(code: string): boolean {
  return STAGE_KEEPERS.has(code);
}

/**
 * Wordings that give a code another stage. FMD.1001 is a posting at a locker or pickup point,
 * except when the hub words it as a courier collection booked from the sender: the courier's
 * collection (FMD.1002) follows.
 */
const STATUS_BY_WORDING = new Map<string, ClassifiedStatus>([
  [`FMD.1001\u0000${normalizeStatusWording('We will collect it soon')}`, { status: 'pending', stage: 'registered' }],
]);

/** The stage and status for an InPost hub status code and its wording, or undefined when unmapped. */
export function classifyInpostStatus(code: string, wording = ''): ClassifiedStatus | undefined {
  return STATUS_BY_WORDING.get(`${code}\u0000${normalizeStatusWording(wording)}`) ?? TRACKING_STATUS[code];
}

/** A hub status code. ShipX's statuses give a summary, never a scan. */
const HUB_CODE = /^[A-Z]{3}\.\d{4}$/;

/** The hub's wording of a code, as recorded in statuses.json. */
const HUB_WORDINGS = statuses.entries.flatMap((entry) => (entry.wording && HUB_CODE.test(entry.code)
  ? [{ code: entry.code, wording: normalizeStatusWording(entry.wording), note: entry.note }]
  : []));

/** The stage of a hub wording through the codes it comes with: none when they disagree or one has none. */
const STAGE_BY_WORDING = new Map<string, Stage | undefined>();
for (const { code, wording } of HUB_WORDINGS) {
  const stage = classifyInpostStatus(code, wording)?.stage;
  STAGE_BY_WORDING.set(wording, STAGE_BY_WORDING.has(wording) && STAGE_BY_WORDING.get(wording) !== stage ? undefined : stage);
}

/** Why a redirect or a delay notice has no stage of its own, by its code. */
const KEEPER_NOTES = new Map(HUB_WORDINGS.filter(({ code }) => keepsInpostStage(code)).map(({ code, note }) => [code, note]));

/**
 * What the map says about one scan. A hub scan keeps its code, which stages it; a copy without
 * one is staged by its wording through the code it comes with, and a scan the hub sent without
 * wording keeps its code as its wording. A redirect or a delay notice takes the stage of the scan
 * before it, which the stored scan does not keep.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const hubCode = (code && HUB_CODE.test(code) ? code : wording).toLocaleUpperCase('en-US');
    return HUB_CODE.test(hubCode) ? classifyInpostStatus(hubCode, wording)?.stage : STAGE_BY_WORDING.get(wording);
  },
  gaps: [
    ...[...STAGE_KEEPERS].map((code) => ({ code, note: KEEPER_NOTES.get(code) ?? 'Takes the stage of the scan before it, which the stored scan does not keep.' })),
    // One wording comes under two redirect codes; it is one gap.
    ...new Map(HUB_WORDINGS.filter(({ code }) => keepsInpostStage(code)).map(({ wording, note }) => [wording, { wording, note }])).values(),
  ],
};
