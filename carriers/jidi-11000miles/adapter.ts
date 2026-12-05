import type { AdapterFactory } from '../../core/adapter/index.js';
import { IntelinkTracker, type IntelinkTenant } from '../chiao-international/intelink.js';
import { statusMap } from './status.js';

/** 11000Miles' company on the Intelink platform, as its site's tracking box opens it, on the platform's own host. */
export const TENANT: IntelinkTenant = {
  carrier: 'jidi-11000miles', provider: '11000Miles', origin: 'https://mms.intelink.net.cn', company: 10355, statusMap,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new IntelinkTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: TENANT.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
