import type { AdapterFactory } from '../../core/adapter/index.js';
import { sharedDpdAppService } from '../dpd-de/service.js';
import { DPD_DELIVERY_UNITS, DPDTracker } from '../dpd/adapter.js';

/**
 * The DPD group's own name for a parcel its guest service holds that no unit claims, read through
 * the myDPD guest protocol under Belgium's selector, which reads a parcel wherever DPD places it.
 */
export const adapter: AdapterFactory = (environment) => {
  const tracker = new DPDTracker({
    group: true,
    fetcher: environment.fetcher,
    recorder: environment.recorder,
    userAgent: environment.userAgent,
    // The unit of the country DPD delivers in reads the same parcel with its own scans and places.
    handsTo: DPD_DELIVERY_UNITS,
    // The record of the shop a parcel waits at, which a verified scan names by its id alone.
    shops: sharedDpdAppService(environment),
  });
  return {
    id: 'dpd-group', recordsSteps: true, steps: ['direct'],
    // The reader's optional postcode unlocks verified scans with their places; without one DPD answers unverified.
    track: (input, context) => tracker.fetch(input.number, input.postcode ?? '', context),
    // Only a parcel no DPD unit claims: one sent by a unit whose network does not claim its sends, placed in
    // Belgium or in a country without a unit that answers for it.
    recognize: async (number, context) => ({ known: await tracker.recognizes(number, context) }),
  };
};
