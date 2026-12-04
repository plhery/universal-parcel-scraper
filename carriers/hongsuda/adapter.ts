import type { AdapterFactory } from '../../core/adapter/index.js';
import { HualeiTracker, type HualeiTenant } from '../gzyl/hualei.js';

/** HSD Express's tenant of the Hualei platform, its client site, which answers over HTTPS. */
export const ORIGIN = 'https://client.hsd-express.cn';

/**
 * No HSD Express record has been seen, so the tenant names no number shape, partner or wording of its own: the shared
 * rules stage the rows they read. Rows a partner abroad writes can come on its clock, which the record does not name,
 * so every row keeps its wall clock. The tenant's tracking page asks for a login, so the track interface's no-row
 * answer is the not-found, as the site's tracking box shows it.
 */
export const TENANT: HualeiTenant = { carrier: 'hongsuda', provider: 'HSD Express', origin: ORIGIN, stage: () => undefined, wallClocks: true, trackOnly: true };

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HualeiTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'hongsuda', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
