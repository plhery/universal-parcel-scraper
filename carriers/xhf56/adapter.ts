import type { AdapterFactory } from '../../core/adapter/index.js';
import { LqfastTracker, type LqfastTenant } from '../anjiexin56/lqfast.js';
import { xinhongfuStage, statusMap } from './status.js';

/** Xinhongfu Logistics (深圳市鑫宏福物流) on Lanqiao's waybill portal, under the company id its site's query form posts. */
export const XINHONGFU: LqfastTenant = {
  carrier: 'xhf56', provider: 'Xinhongfu Logistics', companyId: 'yYrbhXql+4KNKqYlXwwSdg==', stage: xinhongfuStage, statusMap,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new LqfastTracker(XINHONGFU, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: XINHONGFU.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
