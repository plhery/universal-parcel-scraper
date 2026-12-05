import type { AdapterFactory } from '../../core/adapter/index.js';
import { IntelinkTracker, type IntelinkTenant } from './intelink.js';
import { statusMap } from './status.js';

/** CHIAO's company on the Intelink platform, as its site's tracking box asks it, on the host the box posts to. */
export const TENANT: IntelinkTenant = {
  carrier: 'chiao-international', provider: 'CHIAO', origin: 'https://chiao.intelink.net.cn', company: 10487, statusMap,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new IntelinkTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: TENANT.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
