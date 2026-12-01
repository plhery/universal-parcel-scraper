import type { AdapterFactory } from '../../core/adapter/index.js';
import { LqfastTracker, type LqfastTenant } from '../anjiexin56/lqfast.js';
import { benliStage, statusMap } from './status.js';

/** Benli Supply Chain (深圳市奔力供应链) on Lanqiao's waybill portal, under the company id its site's query form posts. */
export const BENLI: LqfastTenant = {
  carrier: 'blex56', provider: 'Benli Supply Chain', companyId: '6aHhr68h+tTc5UwgevygUA==', stage: benliStage, statusMap,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new LqfastTracker(BENLI, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: BENLI.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
