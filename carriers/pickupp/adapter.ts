import type { AdapterFactory } from '../../core/adapter/index.js';
import { PickuppTracker, pickuppOrderUrl } from './gateway.js';
import { CARRIER, PICKUPP_HK } from './parser.js';

/** The lookup of one order number, as the portal makes it. */
export const pickuppHkOrderUrl = (number: string): string => pickuppOrderUrl(PICKUPP_HK, number);

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PickuppTracker(PICKUPP_HK, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
