import type { AdapterFactory } from '../../core/adapter/index.js';
import { LqfastTracker, type LqfastTenant } from '../anjiexin56/lqfast.js';
import { juyuanStage, statusMap } from './status.js';

/** Juyuan Logistics (贵州聚缘物流) on Lanqiao's waybill portal, under the company id its site links with. */
export const JUYUAN: LqfastTenant = {
  carrier: 'juyuanwuliu', provider: 'Juyuan Logistics', companyId: 'qZJ95M+X79Zm18r4Z8kW4g==', stage: juyuanStage, statusMap,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new LqfastTracker(JUYUAN, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: JUYUAN.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
