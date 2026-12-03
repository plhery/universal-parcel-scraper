import type { AdapterFactory } from '../../core/adapter/index.js';
import { HualeiTracker, type HualeiTenant } from '../gzyl/hualei.js';

/** Jikuaida's site, which relays its Hualei tenant's track interface as `/selectTrack`. */
export const ORIGIN = 'https://jikuaida.com';

/**
 * No Jikuaida record has been seen, so the tenant names no partner or wording of its own: the shared
 * rules stage the rows they read. Rows a partner abroad writes can come on its clock, which the record
 * does not name, so every row keeps its wall clock. The site relays no `trackIndex.htm` page.
 */
export const TENANT: HualeiTenant = {
  carrier: 'jikuaida', provider: 'Jikuaida Logistics', origin: ORIGIN, trackPath: '/selectTrack',
  stage: () => undefined, wallClocks: true, trackOnly: true,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HualeiTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'jikuaida', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
