import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** The stage codes the order page draws, with the heading it gives each, from the order to the signature. */
const STAGES: ReadonlyMap<string, readonly [string, Stage]> = new Map([
  ['ORDER', ['订单处理', 'registered']],
  ['TASK', ['仓库作业', 'accepted']],
  ['DISPATCH', ['排车调度', 'in_transit']],
  ['TRANSPORT', ['运输中', 'in_transit']],
  ['DISTRIBUTING', ['派送中', 'out_for_delivery']],
  ['SIGN', ['已签收', 'delivered']],
]);

/** The heading the page draws for a stage code, or an empty string. */
export const anntoStageName = (code: string) => STAGES.get(code)?.[0] ?? '';

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? STAGES.get(code)?.[1] : undefined),
  gaps: [],
};
