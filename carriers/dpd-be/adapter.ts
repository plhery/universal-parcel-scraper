import type { AdapterFactory } from '../../core/adapter/index.js';
import { sharedDpdAppService } from '../dpd-de/service.js';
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
    // The record of the shop a parcel waits at, which a verified scan names by its id alone.
    shops: sharedDpdAppService(environment),
  });
  return {
    id: 'dpd-be', recordsSteps: true, steps: ['direct'],
    // The reader's optional postcode unlocks verified scans with their places; without one DPD answers unverified.
    track: (input, context) => tracker.fetch(input.number, input.postcode ?? '', context),
    // The business unit that sent the parcel; a parcel no DPD unit claims is the group's (`dpd-group`).
    recognize: async (number, context) => ({ known: await tracker.recognizes(number, context) }),
  };
};
