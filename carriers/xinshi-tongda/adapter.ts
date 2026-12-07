import type { AdapterFactory } from '../../core/adapter/index.js';
import { HualeiTracker, type HualeiTenant } from '../gzyl/hualei.js';
import { isXinshiTongdaNotice, xinshiTongdaEnglish, xinshiTongdaStage } from './status.js';

/** Xinshi Tongda International's tenant of the Hualei platform, which answers over plain HTTP only. */
export const ORIGIN = 'http://xstd.hailei2018.com:8082';

/**
 * The map stages the platform's own rows, by their wording, as its other tenants do, and the shared rules the rest.
 * A label printed or a flight booked keeps the stage of the scan before it.
 * The tenant names no partner. Rows a partner abroad writes can come on its clock, which the record does not name, so
 * every row keeps its wall clock.
 */
export const TENANT: HualeiTenant = {
  carrier: 'xinshi-tongda', provider: 'Xinshi Tongda International', origin: ORIGIN, wallClocks: true,
  stage: xinshiTongdaStage, english: xinshiTongdaEnglish, notice: isXinshiTongdaNotice,
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HualeiTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'xinshi-tongda', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
