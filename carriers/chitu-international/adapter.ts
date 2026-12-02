import type { AdapterFactory } from '../../core/adapter/index.js';
import { HualeiTracker, type HualeiTenant } from '../gzyl/hualei.js';
import { HDGJ, HDGJ_ORIGIN } from '../hdgj/parser.js';

/** Bright East International's (皓东国际, HDGJ) tenant of the Hualei platform, which Chitu's tracking page relays. */
export const ORIGIN = HDGJ_ORIGIN;

/**
 * Chitu's records are Bright East International's, so they are read as HDGJ reads them: its stages,
 * its split of rows copied from USPS and its clocks. Only the carrier and the provider's name are Chitu's.
 */
export const TENANT: HualeiTenant = { ...HDGJ, carrier: 'chitu-international', provider: 'Chitu International' };

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HualeiTracker(TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'chitu-international', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
