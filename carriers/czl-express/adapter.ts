import type { AdapterFactory } from '../../core/adapter/index.js';
import { HualeiTracker, type HualeiTenant } from '../gzyl/hualei.js';

/** The tracker exp.czl.net embeds, and the relay its script posts numbers to. */
export const PAGE = 'https://tms-go.czl.net/track/';
export const RELAY = 'https://tms-go.czl.net/api/tms/track-search';

/**
 * CZL Express's Hualei tenant, reached only through the relay its own tracker asks. No CZL record has
 * been seen, so the tenant names no partner or wording of its own: the shared rules stage the rows
 * they read. Rows a partner abroad writes can come on its clock, which the record does not name, so
 * every row keeps its wall clock.
 */
export const TENANT: HualeiTenant = { carrier: 'czl-express', provider: 'CZL Express', origin: 'https://tms-go.czl.net',
  relay: RELAY, stage: () => undefined, wallClocks: true, trackOnly: true };

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HualeiTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'czl-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
