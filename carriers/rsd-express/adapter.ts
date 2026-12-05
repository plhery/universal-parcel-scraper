import type { AdapterFactory } from '../../core/adapter/index.js';
import { IntelinkTracker, type IntelinkTenant } from '../chiao-international/intelink.js';
import { statusMap } from './status.js';

/** RSD's company on the Intelink platform, on the tenant host its site links. */
export const TENANT: IntelinkTenant = {
  carrier: 'rsd-express', provider: 'RSD', origin: 'https://rsdexp.intelink.net.cn', company: 10226, statusMap,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new IntelinkTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: TENANT.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
