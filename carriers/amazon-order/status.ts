import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The codes of a shared tracking page's state: its `shortStatus`, the
 * `exceptionStateIdentifier` that overrides it when set, and the
 * `lastReachedMilestone` of its progress bar. LOST is the page that apologises
 * for a late delivery and gives no date; a parcel the recipient refused is
 * RETURNING to Amazon. AVAILABLE_FOR_PICKUP is one waiting in a locker or at a
 * pickup point, whose milestone and promise line already say delivered. A page
 * with an exception can lack both a known status and the milestone, so one whose
 * line says where the parcel is has its stage here: SHIPPING_DELAY is not
 * shipped yet, LATE_LOST_INELIGIBLE on its way and late.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['ORDER_PLACED', 'registered'],
  ['SHIPPING_SOON', 'registered'],
  ['SHIPPING_DELAY', 'registered'],
  ['SHIPPED', 'in_transit'],
  ['IN_TRANSIT', 'in_transit'],
  ['LATE_LOST_INELIGIBLE', 'in_transit'],
  ['OUT_FOR_DELIVERY', 'out_for_delivery'],
  ['AVAILABLE_FOR_PICKUP', 'ready_for_pickup'],
  ['DELIVERED', 'delivered'],
  ['PICKED_UP', 'delivered'],
  ['RETURNING', 'exception'],
  ['REFUSED_BY_CUSTOMER', 'exception'],
  ['UNDELIVERABLE', 'exception'],
  ['LOST', 'exception'],
]);

export function amazonOrderStage(code: string | undefined): Stage | undefined {
  return code === undefined ? undefined : CODES.get(code);
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => amazonOrderStage(code ?? undefined),
  gaps: [
    { code: 'NO_INFORMATION_AVAILABLE', note: 'Amazon has no news from the carrier; the progress bar\'s milestone gives the stage.' },
    { code: 'UNTRACKABLE_STILL_EXPECTED_DELIVERED', note: 'Amazon can no longer follow the parcel and only supposes it was delivered; the progress bar\'s milestone gives the stage.' },
    { code: 'UNTRACKABLE', note: 'Amazon can\'t follow the parcel; the page has no milestone, so it gives no stage.' },
    { code: 'UNTRACKABLE_POST_PROMISED_DELIVERY_DATE', note: 'Amazon can\'t follow the parcel and the promised day has passed; it says nothing of where the parcel is.' },
    { code: 'EDD_IN_THE_PAST_PRE_FRD', note: 'The delivery estimate has passed; it says nothing of where the parcel is, so the page\'s status gives the stage.' },
  ],
};
