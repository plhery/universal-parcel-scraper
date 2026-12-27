import type { AdapterFactory } from '../../core/adapter/index.js';
import { HualeiTracker, type HualeiTenant } from '../gzyl/hualei.js';
import { lianpaidaEnglish, lianpaidaStage } from './status.js';

/** Lianpaida's tenant of the Hualei platform, which answers over plain HTTP only. */
export const ORIGIN = 'http://159.75.235.87:8082';

/**
 * A record on its line to the Netherlands keeps Lianpaida's number, `LPD` and eleven digits, as the tracking number and
 * GOFO's as the channel's transfer number, without a channel. Rows a partner abroad writes can come on its clock, which
 * the record does not name, so every row keeps its wall clock.
 */
export const TENANT: HualeiTenant = {
  carrier: 'lianpaida', provider: 'Lianpaida', origin: ORIGIN, stage: lianpaidaStage, english: lianpaidaEnglish,
  wallClocks: true, ownNumber: /^LPD\d{11}$/, unlabelledPartners: ['gofo-nl'],
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HualeiTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'lianpaida', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
