import type { AdapterFactory } from '../../core/adapter/index.js';
import { LqfastTracker, type LqfastTenant } from '../anjiexin56/lqfast.js';
import { jiachiStage, statusMap } from './status.js';

/** Jiachi Logistics (嘉驰物流) on Lanqiao's waybill portal, under the company id its site linked. */
export const JIACHI: LqfastTenant = {
  carrier: 'jiachi56', provider: 'Jiachi Logistics', companyId: '1WB/T7X/vcOOPd/8KEO01A==', company: /嘉驰/u,
  stage: jiachiStage, statusMap,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new LqfastTracker(JIACHI, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: JIACHI.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
