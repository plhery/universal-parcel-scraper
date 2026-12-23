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
 * `TRACKING_STATUS_MAP`), live-confirmed on IT/PT/GB consignments 2026-08-31, and
 * InPost's published event codes, https://developers.inpost-group.com/tracking-events,
 * for those no public parcel has shown yet.
 */
import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const each = (codes: readonly string[], reading: ClassifiedStatus) => Object.fromEntries(codes.map((code) => [code, reading]));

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
  // The way back starts, and then leaves for the sender; the sender's receipt is RTS.1002.
  'LMD.9014': { status: 'exception', stage: 'exception' },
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
  // Published as the parcel definitively missing, damaged, destroyed or cancelled. The hub words the first two
  // "Delivery issue, contact us", weeks after the last scan and without a round.
  'EOL.9001': { status: 'exception', stage: 'exception' },
  'EOL.9002': { status: 'exception', stage: 'exception' },
  'EOL.9003': { status: 'exception', stage: 'exception' },
  'EOL.9004': { status: 'exception', stage: 'exception' },
  'RTS.1001': { status: 'exception', stage: 'exception' },
  'RTS.1002': { status: 'exception', stage: 'returned' },
  // Published codes: another operator's hand-over to InPost, a round with its window, the waits at a
  // locker, shop or branch, the ways to leave the parcel, and what kept a round from leaving it.
  'HAN.1002': { status: 'in_transit', stage: 'in_transit' },
  'LMD.1009': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  ...each(['LMD.1003', 'LMD.1010', 'LMD.3007', 'LMD.9013', 'LMD.9032', 'LMD.9033', 'LMD.9035'], { status: 'out_for_delivery', stage: 'ready_for_pickup' }),
  ...each(['EOL.1002', 'EOL.1005', 'EOL.1006', 'EOL.1007', 'EOL.1008'], { status: 'delivered', stage: 'delivered' }),
  ...each(['LMD.9005', 'LMD.9007', 'LMD.9008', 'LMD.9009', 'LMD.9010', 'LMD.9018', 'LMD.9020', 'LMD.9023', 'LMD.9024'],
    { status: 'exception', stage: 'failed_attempt' }),
  // Goods InPost may not deliver, and a parcel found damaged.
  ...each(['LMD.9027', 'LMD.9030'], { status: 'exception', stage: 'exception' }),
  // Handed over to a merchant or a new carrier: published as "Not marked as Delivered, since the parcel journey may continue".
  'EOL.1009': { status: 'in_transit', stage: 'in_transit' },
  // Still with its sender or in InPost's fulfilment warehouse.
  ...each(['FUL.1001', 'FUL.1002', 'FMD.1013', 'FMD.1014', 'FMD.9003'], { status: 'pending', stage: 'registered' }),
  // A collection from the sender that did not happen, a parcel held at the depot, a doubt about its address or about fraud.
  ...each(['FMD.1008', 'FMD.1009', 'FMD.1011', 'FMD.1012', 'FMD.1016', 'MMD.1006', 'MMD.1008', 'INF.1002', 'INF.1007'],
    { status: 'exception', stage: 'exception' }),
  // Moves and stops that leave the parcel on its way: a redirect to a locker (LMD.3018) that may still be full, among them.
  ...each(['FUL.1003', 'FUL.1004', 'FUL.1005', 'FMD.1015', 'FMD.9002', 'INF.9013', 'LMD.3017', 'LMD.3018'],
    { status: 'in_transit', stage: 'in_transit' }),
  ...each(['LMD.3019', 'LMD.9028'], { status: 'exception', stage: 'failed_attempt' }),
  // Not collected in time: the way back starts, as under LMD.9014.
  'LMD.9019': { status: 'exception', stage: 'exception' },
};

/**
 * Codes that say nothing of how far the parcel got, so they keep the stage of
 * the event before it. LMD.3013 and LMD.3014 ("Paczka przekierowana") change where it goes
 * and comes straight after creation as well as later; INF.9001 ("Possible
 * delivery delay") is a notice between two moves. The others are the published codes of the same
 * kinds: a redirect ordered, refused or made by InPost, a wish for the round, another delay, a new day,
 * a claim opened, the cash on delivery received.
 */
const STAGE_KEEPERS = new Set(['LMD.3013', 'LMD.3014', 'INF.9001',
  'LMD.3001', 'LMD.3012', 'LMD.3015', 'LMD.3016', 'INF.1004', 'INF.1005', 'INF.9004', 'INF.9005', 'INF.9014', 'INF.9016', 'INF.9018',
  'INF.1001', 'INF.9010', 'FMD.9001']);

const RETURNS = new Set(['LMD.9014', 'LMD.9019', 'RTS.1001']);

/** Whether an InPost hub status code says that InPost takes the parcel back to its sender. */
export function startsInpostReturn(code: string): boolean {
  return RETURNS.has(code);
}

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
