/**
 * Cainiao status vocabulary.
 *
 * Two vocabularies arrive in the same payload and they are not equivalent:
 *
 * - `latestTrace.actionCode` (and `detailList[].actionCode`) is the leg-level
 *   scan code. It is the primary signal, mapped by `ACTION_STATUS` below.
 * - The parcel-level `status` token is a coarse order state. Its vocabulary is
 *   unestablished (real parcels carry values such as DELIVERED, CLEAR_CUSTOMS,
 *   transport, pickup, delivered), so it is only consulted when no action code
 *   is present.
 *
 * Provenance: the action map follows the prior-art client
 * https://github.com/ha-parcel-integrations/ha-cainiao (`parcels.py`
 * `_ACTION_MAP`, 41 codes grouped by leg, MIT).
 */
import type { CarrierStatus } from '../../core/result/index.js';
import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { russianPostKeepsStage, russianPostOperation, russianPostStage } from '../russian-post/status.js';

/** Parcel-level order tokens, used only when the newest trace has no action code. */
export const CAINIAO_STATUS = new Map<string, CarrierStatus>([
  ['WAIT_SELLER_SEND_GOODS', 'pending'],
  ['SELLER_SEND_GOODS', 'pending'],
  ['SELLER_PREPARING', 'pending'],
  ['WAIT_BUYER_ACCEPT_GOODS', 'in_transit'],
  ['DELIVERING', 'in_transit'],
  ['SIGN', 'delivered'],
  ['FAILED', 'exception'],
  ['RETURNED', 'exception'],
]);

// Primary signal, from ha-cainiao parcels.py _ACTION_MAP (41 codes, grouped by
// leg). The parcel-level `status` token vocabulary is unestablished (real
// parcels carry DELIVERED/CLEAR_CUSTOMS/transport/pickup/delivered), so the
// newest latestTrace.actionCode wins and the token is only a fallback.
// LH_HO_OUT_SUCCESS, TD_TRANSWH_OUTBOUND, TD_TRANS_ARRIVE_DCP and
// GTMS_SC_DEPART were seen live on 2026-10-08, between the linehaul's arrival
// and the local partner's round, each worded as one more leg of the journey.
// statuses.json records every code Cainiao's own replies have shown.
export const CAINIAO_ACTION_STATUS = new Map<string, CarrierStatus>([
  ['GWMS_ACCEPT', 'pending'],
  // "Order Created": the last-mile gateway's order for the parcel, before anyone has it.
  ['CREATE_ORDER_CES', 'pending'],
  // "Logistics contract": the pickup order sent to the logistics company, hours before its receipt of the parcel.
  ['PICKUP_ORDER_INFO_NOTIFY', 'pending'],
  // "Warehouse packaging complete": the seller's warehouse packed the order, between its receipt of the order's data and
  // "Package ready for shipping from warehouse".
  ['GWMS_PICK', 'pending'],
  ['GWMS_PACKAGE', 'pending'],
  ['PRE_READY_TO_SHIP', 'pending'],
  ['CONSIGN', 'pending'],
  // Cainiao Express's steps for a partner's parcel before Cainiao Express has
  // it: the shipment's data, then its way from the partner's facility.
  ['LABEL_CREATED', 'pending'],
  ['PARTNER_OUTBOUND_FR', 'in_transit'],
  ['IN_TRANSIT_FR', 'in_transit'],
  ['CW_INBOUND', 'in_transit'],
  // "Failed delivery at consolidation warehouse": the warehouse did not take the parcel in, and it goes back
  // to the seller, as "Package not accepted by sorting center" (`SC_INBOUND_FAILURE`).
  ['CW_INBOUND_FAILURE', 'exception'],
  // "Arrived at warehouse": the consolidation warehouse signs the parcel in, before its "Departed from warehouse".
  ['CW_SIGN_IN_SUCCESS', 'in_transit'],
  ['CW_OUTBOUND', 'in_transit'],
  ['CW_COMMON_PROCESSING1', 'in_transit'],
  // "Your package is processing": the consolidation warehouse still has the parcel, between its "Processing at warehouse"
  // and "Departed from warehouse".
  ['CW_COMMON_PROCESSING2', 'in_transit'],
  ['PU_PICKUP_SUCCESS', 'in_transit'],
  // "Received by logistics company", as Cainiao also words PU_PICKUP_SUCCESS: the first carrier signing the parcel in from
  // the seller, after "Awaiting seller dispatch" and before the sorting center.
  ['PU_SIGN_IN_SUCCESS', 'in_transit'],
  // "Package picked up. On the way to sorting center.", the town in brackets before it: the first carrier's pickup from
  // the seller, before the sorting center, as PU_PICKUP_SUCCESS.
  ['PU_SD_PICKUP_SUCCESS', 'in_transit'],
  ['GWMS_OUTBOUND', 'in_transit'],
  ['SC_INBOUND_SUCCESS', 'in_transit'],
  ['SC_OUTBOUND_SUCCESS', 'in_transit'],
  ['SC_TRANS_INBOUND_SUCCESS', 'in_transit'],
  ['SC_TRANS_OUTBOUND_SUCCESS', 'in_transit'],
  ['SC_HO_OUT_SUCCESS', 'in_transit'],
  ['SC_INBOUND', 'in_transit'],
  // "Package not accepted by sorting center": the sorting center turned the parcel away.
  ['SC_INBOUND_FAILURE', 'exception'],
  // The airline would not take the parcel at the departure hub; the way back follows.
  ['LH_HO_AIRLINE_FAILURE', 'exception'],
  ['SC_SORTING', 'in_transit'],
  ['SC_OUTBOUND', 'in_transit'],
  // "Processing delay at sorting center": a delay before the parcel leaves, not a fault.
  ['SC_OUTBOUND_FAILURE', 'in_transit'],
  // Cainiao's linehaul and transfer callbacks at the departure hub, worded "Operate success" (one spelled
  // TRANSFE_STATUS_START_PARCLE_CALLBACK), around the export clearance; the transit port's reroute, worded with the main
  // waybill's code; then the destination's notice of the cargo's arrival ("货物到达") and its collection from the ground
  // handler for the import clearance ("清关提货成功"). All on the way.
  ['LINEHAUL_PARCEL_FORWARD_PREBOOKING_PLAN_SUCCESS_CALLBACK', 'in_transit'],
  ['LINEHAUL_PARCEL_FORWARD_CREATE_PICKING_LIST_SUCCESS_CALLBACK', 'in_transit'],
  ['LINEHAUL_PARCEL_FORWARD_CREATE_BATCH_SUCCESS_CALLBACK', 'in_transit'],
  ['TRANSFE_STATUS_START_PARCLE_CALLBACK', 'in_transit'],
  ['TRANSFER_STATUS_DECLARE_PARCEL_CALLBACK', 'in_transit'],
  ['TRANSFER_STATUS_LAVER_PARCEL_CALLBACK', 'in_transit'],
  ['TRANSFER_STA_ARRIVE_CALLBACK', 'in_transit'],
  ['TRANSIT_PORT_REROUTE_CALLBACK', 'in_transit'],
  ['CUSTOMS_CC_NOA_CALLBACK', 'in_transit'],
  ['CUSTOMS_CC_PICK_UP_FROM_GHA_CALLBACK', 'in_transit'],
  ['TRANSFER_DEPART', 'in_transit'],
  ['TRANSFER_ARRIVE', 'in_transit'],
  ['CC_EX_START', 'in_transit'],
  ['CC_EX_SUCCESS', 'in_transit'],
  ['LH_HO_IN_SUCCESS', 'in_transit'],
  ['LH_HO_AIRLINE', 'in_transit'],
  ['LH_DEPART', 'in_transit'],
  ['LH_ARRIVE', 'in_transit'],
  ['LH_HO_OUT_SUCCESS', 'in_transit'],
  ['LH_POST_COLLECTION', 'in_transit'],
  ['LH_TRANS_ARRIVE', 'in_transit'],
  ['LH_TRANS_DEPART', 'in_transit'],
  ['COMMON_INTRANSIT', 'in_transit'],
  ['TD_TRANS_DEPART', 'in_transit'],
  ['TD_TRANS_ARRIVE', 'in_transit'],
  ['TD_TRANS_DEPART_C', 'in_transit'],
  ['TD_TRANS_ARRIVE_C', 'in_transit'],
  ['TD_TRANSWH_OUTBOUND', 'in_transit'],
  ['TD_TRANS_ARRIVE_DCP', 'in_transit'],
  ['CC_HO_IN_SUCCESS', 'in_transit'],
  ['CC_IM_START', 'in_transit'],
  ['CC_IM_SUCCESS', 'in_transit'],
  ['CC_HO_OUT_SUCCESS', 'in_transit'],
  ['CC_IM_FAILURE', 'exception'],
  ['CC_IM_EXCEPTION', 'in_transit'],
  ['GTMS_ACCEPT', 'in_transit'],
  // The local delivery company turning the hand-over down because the parcel has not reached the destination yet:
  // "Package not accepted by local delivery company.Package not yet arrived in local destination/destination
  // country". Its receipt follows hours later, so the parcel is still on its way.
  ['GTMS_ACCEPT_FAILURE', 'in_transit'],
  // The partner relabelling the parcel with its own number at its facility.
  ['GTMS_RELABEL', 'in_transit'],
  // A partner accepting the parcel after the hand-off: Cainiao accepted it long before.
  ['SL_ACCEPT', 'in_transit'],
  // "Shipment departed from facility": the hand-over to the courier that delivers the parcel, before its round.
  ['LAST_MILE_HO_SUCCESS', 'in_transit'],
  // "Your package has been delivered to the last mile carrier": the hand-over itself, between the parcel's arrivals at
  // the courier's centres. Nothing has been delivered to anyone yet.
  ['GTMS_HO_IN_SUCCESS', 'in_transit'],
  ['GTMS_SC_ARRIVE', 'in_transit'],
  ['GTMS_DO_ARRIVE', 'in_transit'],
  ['GTMS_STATION_OUT', 'in_transit'],
  ['GTMS_SC_DEPART', 'in_transit'],
  ['SC_ARRIVE', 'in_transit'],
  ['SC_DEPART', 'in_transit'],
  ['OE_DEPART', 'in_transit'],
  // "Depart from transit country or district": the partner's own leg leaving the country the parcel crosses.
  ['GTMS_OE_DEPART', 'in_transit'],
  // "Arrived at last mile station": the delivery carrier's station, before the parcel leaves it for the round.
  ['LM_DELIVERY_ARRIVE', 'in_transit'],
  // "Last Mile Station Outbound": the parcel leaving the last-mile station, hours after the delivery carrier accepted
  // it, as GTMS_STATION_OUT leaves a facility; the round has its own code, LM_DELIVERY_DEPART.
  ['LM_DELIVERY_OUTBOUND', 'in_transit'],
  ['GTMS_DO_DEPART', 'out_for_delivery'],
  ['LM_DELIVERY_DEPART', 'out_for_delivery'],
  // "Out for delivery": the last mile's round, minutes after its sorting centre, which can take the parcel back.
  ['GTMS_DELIVERING', 'out_for_delivery'],
  // "Delivery Started": the courier starting the round, minutes after its "Out for Delivery".
  ['LM_DELIVERY_START', 'out_for_delivery'],
  ['GSTA_INBOUND', 'out_for_delivery'],
  ['GSTA_INFORM_BUYER', 'out_for_delivery'],
  ['GTMS_WAIT_SELF_PICK', 'out_for_delivery'],
  // Station signed, not the recipient — must never read as delivered.
  ['GTMS_STA_SIGNED', 'out_for_delivery'],
  // "Delivered to PUDO": the pickup point took the parcel in, so it waits there, not delivered.
  ['PUDO_DELIVERY', 'out_for_delivery'],
  // The pickup point's own inbound scan after that ("PUDO inbound"), as Ecoscooting's map reads it: waiting there.
  ['PUDO_INBOUND', 'out_for_delivery'],
  ['GTMS_SIGNED', 'delivered'],
  // The recipient collected the parcel from the pickup point ("PUDO sign success"), as Ecoscooting's map reads it.
  ['PUDO_SIGN_SUCCESS', 'delivered'],
  ['LM_SIGN_SUCCESS', 'delivered'],
  // The recipient collected the parcel from the pickup point.
  ['GSTA_SIGN', 'delivered'],
  // The courier could not deliver and tries again: a failed attempt, below.
  ['GTMS_DEL_FAILURE', 'exception'],
  // "A new delivery attempt is ongoing": Cainiao's relay of the courier's missed delivery, with no failure scan of its
  // own for that attempt, whose next round follows: a failed attempt, below.
  ['GTMS_RE_DELIVERING', 'exception'],
  // "Delivered to PUDO Failure": the courier could not leave it at the pickup point (closed): a failed attempt, below.
  ['PUDO_DELIVERY_FAILURE', 'exception'],
  // "PUDO Overdue": nobody collected the parcel from the pickup point in time.
  ['PUDO_OVERDUE', 'exception'],
  // "Delivery Failed": the last-mile gateway's failed round, with the reason in its longer wording: a failed attempt, below.
  ['LM_DELIVERY_FAILURE', 'exception'],
  // The delivery closed as failed after its attempts.
  ['GTMS_SIGN_FAILURE', 'exception'],
  ['GTMS_STA_SIGN_FAILURE', 'exception'],
  // Back at the local warehouse after the failed delivery, on its way back.
  ['RT_INBOUND', 'exception'],
  // The way back to the seller: leaving the consolidation warehouse under the return's number, received by the
  // courier in the country of departure, then "Package delivered to sender" (`RT_EX_SIGNED`, returned below).
  ['RT_CW_OUTBOUND', 'exception'],
  ['RT_EX_PICKUP', 'exception'],
  ['RT_EX_SIGNED', 'exception'],
  // A recipient's return under a number of its own, inside their country (Cainiao's `RETURN`): collected at the local
  // sorting centre, then signed for at the return warehouse as "Package delivered" (`RT_SIGNIN`, returned below).
  ['RT_CARRIER_PICKUP', 'exception'],
  ['RT_SIGNIN', 'exception'],
  // The way back from the departure hub after a failed hand-over to the airline: "Package returning" there,
  // then "Package returning. Departed from warehouse." or "Package returned to warehouse. Outbound success.".
  ['RT_LH_HO', 'exception'],
  ['RT_WH_HO_OUT', 'exception'],
  ['RT_WH_OUTBOUND', 'exception'],
  // "Shipment cancelled" (group AE_GROUP_CANCELLED), under the order's "Abnormal status": the seller's pickup
  // order closed before any pickup, and the parcel will not come, as the shared rules read a cancellation.
  ['PICKUP_ORDER_CLOSED_NOTIFY', 'exception'],
  // "Shipment cancelled" from the sorting centre (`SORTING_CENTER_ORDER_CANCEL_SUCCESS_CALLBACK`): its order for the
  // parcel withdrawn before the parcel arrived, the order's only trace. A cancellation like the closed pickup order.
  // The last mile sending a missorted, damaged or undeliverable parcel back up its own line: a problem, and the sender
  // does not have it.
  ['LAST_MILE_EXCEPTION_RETURN_CALLBACK', 'exception'],
  ['SORTING_CENTER_ORDER_CANCEL_SUCCESS_CALLBACK', 'exception'],
  ['EXCEPTION', 'exception'],
]);

/** Out-for-delivery actions that mean "waiting at a pickup point", not "on the van". */
export const CAINIAO_PICKUP_ACTIONS = new Set(['GSTA_INBOUND', 'GSTA_INFORM_BUYER', 'GTMS_WAIT_SELF_PICK', 'GTMS_STA_SIGNED', 'PUDO_DELIVERY', 'PUDO_INBOUND']);

/** Normalize an action code: Cainiao has been seen spelling them with spaces and in lower case. */
export function cainiaoActionCode(value: unknown): string {
  return (typeof value === 'string' ? value : '').trim().toLocaleUpperCase('en-US').replace(/\s+/g, '_');
}

/** Coarse status fallback when Cainiao supplies no action code. */
export function cainiaoStageByStatus(): Partial<Record<CarrierStatus, Stage>> {
  return {
    pending: 'registered',
    in_transit: 'in_transit',
    out_for_delivery: 'out_for_delivery',
    delivered: 'delivered',
    exception: 'exception',
  };
}

/** Each scan keeps its own milestone even after the parcel progresses. */
export function cainiaoActionStage(code: string): Stage | undefined {
  if (CAINIAO_PICKUP_ACTIONS.has(code)) return 'ready_for_pickup';
  // Export clearance starts at the departure hub and ends before the parcel leaves the country: the export step, in
  // transit. The destination's customs taking the parcel in, its import clearance and a delay in it are customs.
  if (['CC_IM_START', 'CC_IM_EXCEPTION', 'CC_HO_IN_SUCCESS'].includes(code)) return 'customs';
  if (['PU_PICKUP_SUCCESS', 'PU_SIGN_IN_SUCCESS', 'PU_SD_PICKUP_SUCCESS'].includes(code)) return 'accepted';
  // Cainiao's last-mile gateway words it "Delivery Attempt Failure" in its
  // `delivery_failed` group (seen live through Ecoscooting, another client).
  if (['GTMS_DEL_FAILURE', 'GTMS_RE_DELIVERING', 'LM_DELIVERY_FAILURE', 'PUDO_DELIVERY_FAILURE'].includes(code)) return 'failed_attempt';
  if (['RT_INBOUND', 'RT_EX_SIGNED', 'RT_SIGNIN'].includes(code)) return 'returned';
  const status = CAINIAO_ACTION_STATUS.get(code);
  return status ? cainiaoStageByStatus()[status] : undefined;
}

// The code of a scan Cainiao relays in the destination post's own words, spelled as Cainiao spells it.
const RELAYED_ACTION = 'VISIBLE_UNKOWN';
/** A wording without the town or the office in front of it. */
const unplaced = (wording: string): string => wording.replace(/^\[[^\]]*\]\s*/, '');

/**
 * The operation of Russian Post in a scan Cainiao relays in its words, "[CN 101000] Прием", for a parcel on its way to
 * Russia: Russian Post's code for it, or undefined.
 */
const relayedOperation = (code: string, wording: string): string | undefined => (code === RELAYED_ACTION ? russianPostOperation(unplaced(wording)) : undefined);

/** Whether a scan is a relayed operation that moves nothing, such as a notice sent to the addressee. */
export function relayedNotice(code: string, wording: string): boolean {
  const operation = relayedOperation(code, wording);
  return operation !== undefined && russianPostKeepsStage(operation);
}

/** Whether a scan is a relayed return operation, which starts the parcel's way back to its sender. */
export const relayedReturn = (code: string, wording: string): boolean => relayedOperation(code, wording)?.startsWith('3.') === true;

/**
 * Cainiao's code for a courier's scan it has no name for. Its sentence alone says what happened, by `normalizeStatusWording`
 * wording: the delivery company holding the parcel's data, written before the logistics company receives the parcel.
 */
const UNNAMED_ACTION = 'UNKNOWN';
const UNNAMED_SCANS: ReadonlyMap<string, Stage> = new Map([['shipment not yet received or processed', 'registered']]);

/**
 * A scan's stage, by its code, or by Russian Post's own map for one relayed in its words. The post's acceptance
 * ("Прием") follows the parcel's own at the line, as `LH_POST_COLLECTION` does, and its office of exchange is a stop
 * on the way, in China first: both are in transit. The marketplace's data for customs comes before the parcel.
 */
export function cainiaoScanStage(code: string, wording: string): Stage | undefined {
  const operation = relayedOperation(code, wording);
  if (code === UNNAMED_ACTION) return UNNAMED_SCANS.get(normalizeStatusWording(wording));
  if (!operation) return cainiaoActionStage(code);
  if (operation === '39.7') return 'registered';
  return operation.startsWith('1.') || operation === '8.5' ? 'in_transit' : russianPostStage(operation, '')?.stage;
}

/** The status of a parcel standing at a relayed operation. */
export function relayedStatus(stage: Stage): CarrierStatus {
  if (stage === 'delivered' || stage === 'out_for_delivery') return stage;
  if (stage === 'registered') return 'pending';
  return stage === 'exception' || stage === 'failed_attempt' || stage === 'returned' ? 'exception' : 'in_transit';
}

/**
 * Cainiao's standard sentences, by `normalizeStatusWording` wording without the town bracket, and the code each comes
 * with: for a scan kept without its code, as events once were and as a universal provider relays them.
 */
const UNCODED_SCANS: ReadonlyMap<string, string> = new Map([
  ['shipment information received by warehouse electronically', 'GWMS_ACCEPT'],
  ['warehouse packaging complete', 'GWMS_PICK'],
  ['package ready for shipping from warehouse', 'GWMS_PACKAGE'],
  ['package shipped out from warehouse', 'GWMS_OUTBOUND'],
  ['received by logistics company', 'PU_PICKUP_SUCCESS'],
  ['processing at sorting center', 'SC_INBOUND_SUCCESS'],
  ['departed from sorting center', 'SC_OUTBOUND_SUCCESS'],
  ['arrived at warehouse', 'CW_SIGN_IN_SUCCESS'],
  ['received by warehouse', 'CW_INBOUND'],
  ['processing at warehouse', 'CW_COMMON_PROCESSING1'],
  ['departed from warehouse', 'CW_OUTBOUND'],
  ['export customs clearance started', 'CC_EX_START'],
  ['export customs clearance complete', 'CC_EX_SUCCESS'],
  ['arrived at departure transport hub', 'LH_HO_IN_SUCCESS'],
  ['leaving from departure country/region', 'LH_HO_AIRLINE'],
  ['departed from departure country/region', 'LH_DEPART'],
  ['arrived at linehaul office', 'LH_ARRIVE'],
  ['handed over from linehaul office', 'LH_HO_OUT_SUCCESS'],
  ['arrived in transit country/region', 'TD_TRANS_ARRIVE'],
  ['departed from transit country/region', 'TD_TRANS_DEPART'],
  ['leaving transit country/region', 'TD_TRANSWH_OUTBOUND'],
  ['awaiting for transit to final delivery office', 'TD_TRANS_ARRIVE_DCP'],
  ['import customs clearance started', 'CC_IM_START'],
  ['import customs clearance complete', 'CC_IM_SUCCESS'],
  ['received by local delivery company', 'GTMS_ACCEPT'],
  ['arrived at destination country/region sorting center', 'GTMS_SC_ARRIVE'],
  ['departed from destination country/region sorting center', 'GTMS_SC_DEPART'],
]);

/** Cainiao's records that move no parcel: each keeps the stage of the scan before it. */
const NOTICES = [
  { code: 'GTMS_ORDER_INFO_UPDATE', note: "The order's delivery details changed, which moves no parcel: it keeps the stage of the scan before it." },
  { code: 'CHANGE_ADDRESS', note: 'The delivery address changed ("Address updated"), at the minute of a failed attempt and before the parcel goes to a pickup point: it moves no parcel, so it keeps the stage of the scan before it.' },
  { code: 'PARCEL_ORDER_INFO_UPDATE', note: 'The order changed from a self-pickup to a home delivery ("Self-pickup converted to home delivery"), which moves no parcel: it keeps the stage of the scan before it.' },
  { code: 'SC_TRANS_INBOUND_FAILURE', note: 'A transit sorting center\'s inbound that did not go through, worded only "Carrier update": it names no movement and no fault, so it keeps the stage of the scan before it.' },
  { code: 'LAST_MILE_ASN_NOTIFY', note: 'Cainiao\'s advance notice of the parcel to the courier that delivers it, worded "Last-mile delivery forecast" or only "Carrier update": sent seconds after a scan and naming no delivery date, it is no planned step and moves nothing, so it keeps the stage of the scan before it.' },
];

export const CAINIAO_NOTICE_ACTIONS: ReadonlySet<string> = new Set(NOTICES.map((notice) => notice.code));

/** Cainiao's own wording for a notice it also sends with the placeholder "Carrier update" alone. */
export const CAINIAO_NOTICE_WORDINGS: ReadonlyMap<string, string> = new Map([['LAST_MILE_ASN_NOTIFY', 'Last-mile delivery forecast']]);

/**
 * Cainiao's wording for a step whose reply gives an unfilled template key and a value instead
 * ("trackingDescriptionMailno:<return number>"): the return leaving the consolidation warehouse
 * is worded as the same return leaving the warehouse (`RT_WH_HO_OUT`).
 */
export const CAINIAO_TEMPLATE_WORDINGS: ReadonlyMap<string, string> = new Map([['RT_CW_OUTBOUND', 'Package returning. Departed from warehouse.']]);

const CARRIER_NOTE = /^(.*?\S)\s*[,，]\s*Carrier note\s*[:：]\s*(.*)$/is;

/**
 * A Cainiao step as the providers relay it, its standard wording followed by the carrier's own sentence
 * ("Arrived at sorting center, Carrier note: …"), shown as Cainiao's tracker shows it: the standard wording
 * alone, or the carrier's sentence where the standard one is the placeholder "Carrier update". Any other
 * wording as it is.
 */
export function withoutCarrierNote(wording: string): string {
  const [, step, note] = CARRIER_NOTE.exec(wording) ?? [];
  if (step === undefined) return wording;
  return /^carrier update$/i.test(step.trim()) ? note!.trim() || step : step;
}

/** The review queue uses the same per-scan mapping as the adapter. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const action = code ? cainiaoActionCode(code) : UNCODED_SCANS.get(unplaced(wording));
    return action ? cainiaoScanStage(action, wording) : undefined;
  },
  gaps: NOTICES.map(({ code, note }) => ({ code, note })),
  gapNote: (code, wording) => (code && relayedNotice(cainiaoActionCode(code), wording)
    ? 'An operation of Russian Post that moves nothing: it keeps the stage of the scan before it.' : undefined),
};
