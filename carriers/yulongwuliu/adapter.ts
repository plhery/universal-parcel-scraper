import type { AdapterFactory } from '../../core/adapter/index.js';
import { LqfastTracker, type LqfastTenant } from '../anjiexin56/lqfast.js';
import { statusMap, yulongStage } from './status.js';

/** Yulong Logistics (裕隆物流) on Lanqiao's waybill portal, under the company id its site links with. */
export const YULONG: LqfastTenant = {
  carrier: 'yulongwuliu', provider: 'Yulong Logistics', companyId: '+8w8Ub/lhA6yLf1TWLD5DA==', company: /裕隆/u,
  stage: yulongStage, statusMap,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new LqfastTracker(YULONG, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: YULONG.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
