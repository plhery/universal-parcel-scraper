import type { ClassifiedStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const DELIVERED: ClassifiedStatus = { status: 'delivered', stage: 'delivered' };
// A pickup point receiving the parcel means it waits there.
const AT_PICKUP_POINT: ClassifiedStatus = { status: 'out_for_delivery', stage: 'ready_for_pickup' };
// The courier leaving it at the point ("Delivered to PUDO": "We will notify you when it is ready for pickup at the
// point") ends the round before the shop checks the parcel in, so it cannot be collected yet.
const LEFT_AT_PICKUP_POINT: ClassifiedStatus = { status: 'out_for_delivery', stage: 'out_for_delivery' };
// The way back to the sender, from the deadline or the failed round that starts it to the hand-over that ends it.
const RETURNING: ClassifiedStatus = { status: 'exception', stage: 'exception' };
const RETURNED: ClassifiedStatus = { status: 'exception', stage: 'returned' };

const CODES = new Map<string, ClassifiedStatus>([
  // Codes of the GTMS/TD family.
  ['GTMS_SIGNED', DELIVERED],
  ['GTMS_PUDO_SIGNED', DELIVERED],
  ['GTMS_STA_SIGNED', LEFT_AT_PICKUP_POINT],
  ['GTMS_PUDO_INBOUND', AT_PICKUP_POINT],
  ['GTMS_PUDO_OVERDUE', RETURNING],
  ['GTMS_SIGN_FAILURE', RETURNING],
  ['RT_SIGNIN_SUCCESS', RETURNED],
  ['RT_DO_DEPART', RETURNING],
  ['RT_DO_ARRIVE', RETURNING],
  ['RT_WH_OUTBOUND', RETURNING],
  ['RT_WH_INBOUND', RETURNING],
  ['GTMS_DO_DEPART', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['GTMS_DEL_FAILURE', { status: 'exception', stage: 'failed_attempt' }],
  // The courier could not leave the parcel at the pickup point ("Service point closed"), as PUDO_DELIVERY_FAILURE.
  ['GTMS_STA_SIGN_FAILURE', { status: 'exception', stage: 'failed_attempt' }],
  // The last-mile carrier taking the parcel over, after the sorting and line-haul
  // scans: Cainiao accepted it long before, as AliExpress's map reads it.
  ['GTMS_ACCEPT', { status: 'in_transit', stage: 'in_transit' }],
  ['TD_TRANSWH_OUTBOUND', { status: 'in_transit', stage: 'in_transit' }],
  ['TD_TRANS_ARRIVE_C', { status: 'in_transit', stage: 'in_transit' }],
  ['In_transit', { status: 'in_transit', stage: 'in_transit' }],
  ['COMMON_INTRANSIT', { status: 'in_transit', stage: 'in_transit' }],
  ['Partner_outbound', { status: 'in_transit', stage: 'in_transit' }],
  ['create', { status: 'pending', stage: 'registered' }],
  ['Label_created', { status: 'pending', stage: 'registered' }],
  // Codes of the last-mile family, which every CN reference uses.
  ['LM_SIGN_SUCCESS', DELIVERED],
  ['PUDO_SIGN_SUCCESS', DELIVERED],
  ['PUDO_DELIVERY', LEFT_AT_PICKUP_POINT],
  // The courier could not leave the parcel at the parcelshop (closed): a failed attempt, not a parcel waiting there.
  ['PUDO_DELIVERY_FAILURE', { status: 'exception', stage: 'failed_attempt' }],
  ['PUDO_INBOUND', AT_PICKUP_POINT],
  ['PUDO_OVERDUE', RETURNING],
  ['LM_UNREACHABLE_RETURN', RETURNING],
  ['RT_RETURN_CREATED', RETURNING],
  ['RT_LM_SIGN_SUCCESS', RETURNED],
  ['RT_LM_DELIVERY_DEPART', RETURNING],
  ['RT_LM_DELIVERY_ARRIVE', RETURNING],
  ['RT_SC_OUTBOUND', RETURNING],
  ['RT_SC_INBOUND', RETURNING],
  ['LM_DELIVERY_ARRIVE', { status: 'in_transit', stage: 'in_transit' }],
  // The last-mile station sending the parcel on, back to the sorting center after a round that failed.
  ['LM_DELIVERY_OUTBOUND', { status: 'in_transit', stage: 'in_transit' }],
  ['LM_DELIVERY_DEPART', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['LM_DELIVERY_FAILURE', { status: 'exception', stage: 'failed_attempt' }],
  ['LM_PARCEL_EXCEPTION', { status: 'exception', stage: 'exception' }],
  ['SL_ACCEPT', { status: 'in_transit', stage: 'in_transit' }],
  ['TRANSFER_ARRIVE', { status: 'in_transit', stage: 'in_transit' }],
  ['TRANSFER_DEPART', { status: 'in_transit', stage: 'in_transit' }],
  ['SC_OUTBOUND', { status: 'in_transit', stage: 'in_transit' }],
  ['SC_INBOUND', { status: 'in_transit', stage: 'in_transit' }],
  // A transfer centre between sorting centres: arrived, then ready to go on.
  ['TC_INBOUND', { status: 'in_transit', stage: 'in_transit' }],
  ['TC_OUTBOUND', { status: 'in_transit', stage: 'in_transit' }],
  // Sorting and consolidation between the sorting center's intake and its outbound scan.
  ['SC_SORTING', { status: 'in_transit', stage: 'in_transit' }],
  ['SC_CONSOLIDATION', { status: 'in_transit', stage: 'in_transit' }],
  // An operational anomaly at the sorting center that the carrier says it is resolving.
  ['SC_EXCEPTION', { status: 'exception', stage: 'exception' }],
  ['PU_PICKUP_SUCCESS', { status: 'in_transit', stage: 'accepted' }],
  ['CREATE_ORDER_CES', { status: 'pending', stage: 'registered' }],
]);

/** Whether a scan's code is on the way back to the sender, its start and its end included. */
export function isEcoscootingReturn(code: string): boolean {
  const status = CODES.get(code);
  return status === RETURNING || status === RETURNED;
}

const PROBLEM: ClassifiedStatus = { status: 'exception', stage: 'exception' };

/** The codes of a failed attempt that also carry a problem no courier's round met. */
const FAILURES: ReadonlySet<string> = new Set(['GTMS_DEL_FAILURE', 'LM_DELIVERY_FAILURE']);

/**
 * The stage of a scan's code. A failed delivery's code also closes a lost
 * parcel ("Your shipment delivery attempt failed [Parcel lost]"), days or weeks
 * after its last round, and `GTMS_DEL_FAILURE` the last-mile family's exception
 * ("encountered an exception at last mile station"): neither is an attempt, so
 * both are the problem `LM_PARCEL_EXCEPTION` names.
 */
export function ecoscootingStatus(code: string, description = ''): ClassifiedStatus | undefined {
  if (FAILURES.has(code) && /encountered an exception|\[Parcel lost\]/i.test(description)) return PROBLEM;
  return CODES.get(code);
}

/** What the map says about one scan: every scan carries its code. */
export const statusMap: CarrierStatusMap = { stage: (code, wording) => code ? ecoscootingStatus(code, wording)?.stage : undefined, gaps: [] };
