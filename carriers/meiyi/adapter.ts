import type { AdapterFactory } from '../../core/adapter/index.js';
import { T6Tracker, type T6Tenant } from '../eudore/t6.js';
import { meiyiStage, statusMap } from './status.js';

/** Meiyi's own T6 tracker, on a bare address over plain HTTP only. */
export const MEIYI_ORIGIN = 'http://8.129.30.247:9999';

/** Meiyi International Logistics (美易国际), a tenant of the T6 platform. */
export const MEIYI: T6Tenant = { carrier: 'meiyi', provider: 'Meiyi', origin: MEIYI_ORIGIN, stage: meiyiStage, statusMap };

export const adapter: AdapterFactory = (environment) => {
  const tracker = new T6Tracker(MEIYI, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: MEIYI.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
