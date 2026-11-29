import type { AdapterFactory } from '../../core/adapter/index.js';
import { LqfastTracker, type LqfastTenant } from '../anjiexin56/lqfast.js';
import { shunshanfaStage, statusMap } from './status.js';

/** Shunshanfa Logistics (顺善发物流) on Lanqiao's waybill portal, under the company id its group's sites link. */
export const SHUNSHANFA: LqfastTenant = {
  carrier: 'ahgbwl', provider: 'Shunshanfa Logistics', companyId: 'rOPbM4rH3HB9GgJweZ2fvA==', company: /顺善发/u,
  stage: shunshanfaStage, statusMap,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new LqfastTracker(SHUNSHANFA, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: SHUNSHANFA.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
