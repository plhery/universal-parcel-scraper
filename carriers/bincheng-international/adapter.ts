import type { AdapterFactory } from '../../core/adapter/index.js';
import { IntelinkTracker, type IntelinkTenant } from '../chiao-international/intelink.js';
import { statusMap } from './status.js';

/** BCGJ's company on the Intelink platform, as its site's tracking link opens it, on the platform's own host. */
export const TENANT: IntelinkTenant = {
  carrier: 'bincheng-international', provider: 'BCGJ', origin: 'https://mms.intelink.net.cn', company: 10537, statusMap,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new IntelinkTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: TENANT.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
