import type { ClassifiedStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

export const RELEASED = 'Released to authorized representative';

const DELIVERED: ClassifiedStatus = { status: 'delivered', stage: 'delivered' };

// LBC's own scan wordings, as the web history and the app's code 0 word them.
const WORDINGS: readonly [RegExp, ClassifiedStatus][] = [
  // Collected at the branch by the person the row names, on the day it gives.
  [/^(?:Delivered|Released to authorized representative|Claimed by\s.+\sat LBC\s.+\son\s\d{1,2}\/\d{1,2}\/\d{4}\.?)$/, DELIVERED],
  // Waiting at the branch for whoever collects it.
  [/^Shipment is (?:now ready|still pending) for pick-up at\s+\S/, { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  [/^Please expect delivery within the day\.$/, { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  [/^(?:Shipment has been accepted at\s+.+\.|PICKED UP BY LBC)$/, { status: 'in_transit', stage: 'accepted' }],
  [/^(?:Shipment has been received at\s+.+\.$|Shipment is en route to\s+.+\.|Shipment has left the origin\b)/, { status: 'in_transit', stage: 'in_transit' }],
  // Too late for the day's round; on its way to the branch the recipient collects it from.
  [/^(?:Shipment arrived late at destination\.|Shipment is being transferred to the other destination for pick-up\.)/, { status: 'in_transit', stage: 'in_transit' }],
];

/**
 * A cash-on-delivery parcel's rows about its money, written once it is delivered: the sender is
 * sent the number to collect the amount with, then collects it. Neither moves the parcel.
 */
const PAYOUT = /^(?:Payment for your COD\/COP shipment has been claimed\b|Branch Collect tracking number has been sent\b)/i;

/** Whether a scan is about the parcel's cash on delivery and not about the parcel. */
export function isLbcPayout(code: string, description: string): boolean {
  return code === '1011' || PAYOUT.test(description);
}

/** The stage LBC's own scan wording names. */
export function classifyLbcWording(description: string): ClassifiedStatus | undefined {
  return WORDINGS.find(([pattern]) => pattern.test(description))?.[1];
}

const CODES: Readonly<Record<string, ClassifiedStatus>> = {
  '1': DELIVERED,
  '4': { status: 'exception', stage: 'failed_attempt' },
  // The courier's own result at the door is an unknown consignee; the public wording only says "with a concern".
  '9': { status: 'exception', stage: 'failed_attempt' },
  // Released to an authorized representative.
  '5': DELIVERED,
  // At the branch: collected by its receiver, still waiting for them, ready for them.
  '15': DELIVERED,
  '16': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  '9002': { status: 'out_for_delivery', stage: 'ready_for_pickup' },
  '8000': { status: 'in_transit', stage: 'accepted' },
  '8002': { status: 'out_for_delivery', stage: 'out_for_delivery' },
  '8810': { status: 'in_transit', stage: 'in_transit' },
  '8820': { status: 'in_transit', stage: 'in_transit' },
  '1004': { status: 'in_transit', stage: 'in_transit' },
  // Sent on to the branch the recipient collects it from; too late for the day's round.
  '17': { status: 'in_transit', stage: 'in_transit' },
  '19': { status: 'in_transit', stage: 'in_transit' },
};

/** An app scan's stage. Code 0 carries several kinds of scan, which LBC's wording tells apart. */
export function classifyLbcScan(code: string, description: string): ClassifiedStatus | undefined {
  return Object.hasOwn(CODES, code) ? CODES[code] : code === '0' ? classifyLbcWording(description) : undefined;
}

const STORED_WORDINGS = WORDINGS.map(([pattern, status]) => [new RegExp(pattern.source, 'i'), status] as const);

/**
 * What the map says about one scan: its code, or for a scan stored from the old website,
 * which has none, its wording, as the adapter reads them.
 */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code !== null && code !== '0' ? classifyLbcScan(code, '')
    : STORED_WORDINGS.find(([pattern]) => pattern.test(wording))?.[1])?.stage,
  gaps: [],
  gapNote: (code, wording) => (isLbcPayout(code ?? '', wording)
    ? 'The cash on delivery, sent to its sender once the parcel is delivered: money, not the parcel.' : undefined),
};
