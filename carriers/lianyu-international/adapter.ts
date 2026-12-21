import type { AdapterFactory } from '../../core/adapter/index.js';
import { HualeiTracker, type HualeiTenant } from '../gzyl/hualei.js';
import { lianyuStage } from './status.js';

/** Lianyu International's tenant of the Hualei platform, which answers over plain HTTP only. */
export const ORIGIN = 'http://www.lygjexpress.cn:8082';

/**
 * The tenant names no number shape or partner of its own. Its map stages the platform's own rows and leaves the rest
 * to the shared rules. Rows a partner abroad writes can come on its clock, which the record does not name, so every
 * row keeps its wall clock.
 */
export const TENANT: HualeiTenant = { carrier: 'lianyu-international', provider: 'Lianyu International', origin: ORIGIN, stage: lianyuStage, wallClocks: true };

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HualeiTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'lianyu-international', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
