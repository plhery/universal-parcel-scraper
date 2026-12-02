import type { AdapterFactory } from '../../core/adapter/index.js';
import { HualeiTracker, type HualeiTenant } from '../gzyl/hualei.js';

/** The Tencent Cloud function Raydo Logistics's tracking page asks, which passes on its Hualei tenant's track interface and nothing else. */
export const ORIGIN = 'https://1412015296-dkb94fe5pb.ap-guangzhou.tencentscf.com';

/**
 * No Raydo Logistics record has been seen, so the tenant names no number shape, partner or wording of its
 * own: the shared rules stage the rows they read. Rows a partner abroad writes can come on its clock,
 * which the record does not name, so every row keeps its wall clock.
 */
export const TENANT: HualeiTenant = { carrier: 'raydo-logistics', provider: 'Raydo Logistics', origin: ORIGIN, stage: () => undefined, wallClocks: true, trackOnly: true };

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HualeiTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'raydo-logistics', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
