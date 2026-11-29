import type { AdapterFactory } from '../../core/adapter/index.js';
import { LqfastTracker, type LqfastTenant } from '../anjiexin56/lqfast.js';
import { statusMap, zhongbangStage } from './status.js';

/** Zhongbang Logistics (众邦物流) on Lanqiao's waybill portal, under the company id its company page carried. */
export const ZHONGBANG: LqfastTenant = {
  carrier: 'zhongbang', provider: 'Zhongbang Logistics', companyId: 'jgxQlnsGL3NtPq0gLRsLWA==', company: /众邦/u,
  stage: zhongbangStage, statusMap,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new LqfastTracker(ZHONGBANG, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: ZHONGBANG.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
