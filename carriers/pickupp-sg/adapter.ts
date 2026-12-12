import type { AdapterFactory } from '../../core/adapter/index.js';
import { PickuppTracker, pickuppOrderUrl } from '../pickupp/gateway.js';
import { CARRIER, PICKUPP_SG } from './parser.js';

/** The lookup of one order number, as the portal makes it. */
export const pickuppSgOrderUrl = (number: string): string => pickuppOrderUrl(PICKUPP_SG, number);

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PickuppTracker(PICKUPP_SG, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
