import type { AdapterFactory } from '../../core/adapter/index.js';
import { HualeiTracker, type HualeiTenant } from '../gzyl/hualei.js';

/** Shennanxing International's tenant of the Hualei platform, which answers over plain HTTP only. */
export const ORIGIN = 'http://www.szsnx.com:8082';

/**
 * Shennanxing International's records name its own number (`SNX…`) as the tracking number and no partner, and the
 * shared rules stage their rows. Rows a partner abroad writes can come on its clock, which the record does not name,
 * so every row keeps its wall clock.
 */
export const TENANT: HualeiTenant = { carrier: 'shennanxing', provider: 'Shennanxing International', origin: ORIGIN, stage: () => undefined, wallClocks: true,
  ownNumber: /^SNX\d{11}$/ };

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HualeiTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'shennanxing', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
