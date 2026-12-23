import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

export interface StoScan extends ClassifiedStatus {
  /** The wording shown for the scan; STO's own sentence is its original wording. */
  wording: string;
}

// The scan types (scanType) STO's trace returns. Others stay unmapped and keep
// their own label for the shared wording rules.
const SCANS: Readonly<Record<string, StoScan>> = {
  收件: { status: 'in_transit', stage: 'accepted', wording: 'Picked up' },
  发件: { status: 'in_transit', stage: 'in_transit', wording: 'Departed' },
  到件: { status: 'in_transit', stage: 'in_transit', wording: 'Arrived' },
  派件: { status: 'out_for_delivery', stage: 'out_for_delivery', wording: 'Out for delivery' },
  // The courier of another company delivers STO's parcel; the memo says the round is under way (正在为您派件).
  第三方代派: { status: 'out_for_delivery', stage: 'out_for_delivery', wording: 'Out for delivery with a partner carrier' },
  // STO's push documentation lists the five below: a stated problem, a parcel kept at its branch for
  // another day, one put in a locker, one another shop took in, and a changed address.
  问题件: { status: 'exception', stage: 'exception', wording: 'Problem reported' },
  留仓件: { status: 'in_transit', stage: 'in_transit', wording: 'Kept at the branch' },
  派件入柜: { status: 'in_transit', stage: 'ready_for_pickup', wording: 'In a parcel locker for collection' },
  第三方代收: { status: 'in_transit', stage: 'ready_for_pickup', wording: 'At a collection point for the recipient' },
  改地址件: { status: 'in_transit', stage: 'in_transit', wording: 'Delivery address changed' },
  驿站代收: { status: 'in_transit', stage: 'ready_for_pickup', wording: 'At a parcel station for collection' },
  柜机代收: { status: 'in_transit', stage: 'ready_for_pickup', wording: 'In a parcel locker for collection' },
  客户签收: { status: 'delivered', stage: 'delivered', wording: 'Delivered' },
  签收: { status: 'delivered', stage: 'delivered', wording: 'Delivered' },
};

/** The scan types of a round, whose wording names the courier. */
export const STO_ROUNDS: ReadonlySet<string> = new Set(['派件', '第三方代派']);

/** The wording of a return scan, which starts the trip back to the sender. */
export const STO_RETURN_STARTED = 'Return to the sender started';

/** The wording of a delivery-side scan on the trip back, by the stage its scan type has. */
export const STO_RETURN_LEG: Readonly<Partial<Record<Stage, string>>> = {
  out_for_delivery: 'Out for delivery back to the sender',
  ready_for_pickup: 'In a parcel locker or station on its way back',
  delivered: 'Returned to the sender',
};

export function stoScan(scanType: string): StoScan | undefined {
  return Object.hasOwn(SCANS, scanType) ? SCANS[scanType] : undefined;
}

/** A scan type the map does not know that names a return (退回, 退件). */
export function isStoReturnScan(scanType: string): boolean {
  return !stoScan(scanType) && /退回|退件/.test(scanType);
}

/**
 * What the map says about one scan, by its scan type and the wording the
 * parser stored for it: the type's own wording (a departure followed by its
 * next facility, a round by its courier in brackets), its wording on the trip
 * back, where a signature is a return and any other scan the return under way, or a return scan's.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const scan = code ? stoScan(code) : undefined;
    if (!scan) return code && isStoReturnScan(code) && wording === normalizeStatusWording(STO_RETURN_STARTED) ? 'exception' : undefined;
    const own = normalizeStatusWording(scan.wording);
    if (wording === own || (code === '发件' && wording.startsWith(`${own} for `))
      || (code && STO_ROUNDS.has(code) && wording.startsWith(`${own} (`))) return scan.stage;
    const back = STO_RETURN_LEG[scan.stage];
    if (back && wording === normalizeStatusWording(back)) return returnLegStage(scan.stage);
    return undefined;
  },
  gaps: [],
};
