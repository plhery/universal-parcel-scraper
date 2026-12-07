import type { AdapterFactory } from '../../core/adapter/index.js';
import { DPD_DELIVERY_UNITS, DPDTracker } from '../dpd/adapter.js';

/** Belgium reads the myDPD guest protocol with its own business-unit selector. */
export const adapter: AdapterFactory = (environment) => {
  const tracker = new DPDTracker({
    country: 'BE',
    fetcher: environment.fetcher,
    recorder: environment.recorder,
    userAgent: environment.userAgent,
    // The unit of the country DPD delivers in reads the same parcel with its own scans and places.
    handsTo: DPD_DELIVERY_UNITS,
  });
  return {
    id: 'dpd-be', recordsSteps: true, steps: ['direct'],
    // The reader's optional postcode unlocks verified scans with their places; without one DPD answers unverified.
    track: (input, context) => tracker.fetch(input.number, input.postcode ?? '', context),
    // The business unit that sent the parcel, or a parcel the guest service holds that no DPD unit claims.
    recognize: async (number, context) => ({ known: await tracker.recognizes(number, context) }),
  };
};
