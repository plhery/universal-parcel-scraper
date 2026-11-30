import type { AdapterFactory } from '../../core/adapter/index.js';
import { LqfastTracker, type LqfastTenant } from '../anjiexin56/lqfast.js';
import { haokangStage, statusMap } from './status.js';

/** Haokang Logistics (豪康物流) on Lanqiao's waybill portal, under the company id its site links. */
export const HAOKANG: LqfastTenant = {
  carrier: 'haokangwl', provider: 'Haokang Logistics', companyId: '+/6oBIYETGC0KFVIdcjA1Q==', company: /豪康/u,
  stage: haokangStage, statusMap,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new LqfastTracker(HAOKANG, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: HAOKANG.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
