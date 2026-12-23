import type { AdapterFactory } from '../../core/adapter/index.js';
import { HualeiTracker, type HualeiTenant } from '../gzyl/hualei.js';
import { dingxinYuntongEnglish, dingxinYuntongStage } from './status.js';

/** Dingxin Yuntong's tenant of the Hualei platform, which answers over plain HTTP only. */
export const ORIGIN = 'http://193.112.129.164:8082';

/**
 * A record on its line to Germany keeps Dingxin Yuntong's number, `FF`, eight digits, `A` and four digits, as the
 * invoice number and DHL's as the tracking number, without a channel. Rows a partner abroad writes can come on its
 * clock, which the record does not name, so every row keeps its wall clock.
 */
export const TENANT: HualeiTenant = {
  carrier: 'dingxin-yuntong', provider: 'Dingxin Yuntong', origin: ORIGIN, stage: dingxinYuntongStage, english: dingxinYuntongEnglish,
  wallClocks: true, ownNumber: /^FF\d{8}A\d{4}$/, unlabelledPartners: ['dhl'],
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HualeiTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'dingxin-yuntong', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
