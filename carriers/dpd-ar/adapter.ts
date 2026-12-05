import type { AdapterFactory } from '../../core/adapter/index.js';
import { DPDTracker } from '../dpd/adapter.js';

/** Argentina reads the myDPD guest protocol with its own business-unit selector. */
export const adapter: AdapterFactory = (environment) => {
  const tracker = new DPDTracker({
    country: 'AR',
    fetcher: environment.fetcher,
    recorder: environment.recorder,
    userAgent: environment.userAgent,
  });
  return {
    id: 'dpd-ar', recordsSteps: true, steps: ['direct'],
    // The catalog asks for no postcode, so DPD answers without verifying the recipient.
    track: (input, context) => tracker.fetch(input.number, '', context),
  };
};
