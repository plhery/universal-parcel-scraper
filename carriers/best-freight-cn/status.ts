import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

// "本次签收(13/13)，剩余0件未签": the pieces signed for, and how many are left.
const ALL_SIGNED = /剩余0件未签/;
// "您的快件已派送至【<branch>】,该票订单为网点自提": the recipient collects it at the branch it has reached.
const AT_BRANCH = /已派送至.{0,120}网点自提/u;

/** The stage of a scan type; a sign-off says nothing until the scan's text leaves no piece to sign for, and an arrival can be the wait at a branch. */
export function bestFreightCnStage(wording: string, memo: string): Stage | undefined {
  const type = normalizeStatusWording(wording);
  if (type === '签收') return ALL_SIGNED.test(memo) ? 'delivered' : undefined;
  if (type === '到件' && AT_BRANCH.test(memo)) return 'ready_for_pickup';
  return typeStage(type);
}

function typeStage(type: string): Stage | undefined {
  switch (type) {
    case '揽收': return 'accepted';
    case '发件': case '到件': case '装车': return 'in_transit';
    case '派件': return 'out_for_delivery';
    case '签收': return 'delivered';
    default: return undefined;
  }
}

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => typeStage(wording), gaps: [] };
