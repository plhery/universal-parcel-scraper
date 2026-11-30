import type { AdapterFactory } from '../../core/adapter/index.js';
import { CourierPortalTracker } from '../logisimple/portal.js';
import { CARRIER, INTER_COURIER } from './parser.js';

export class InterCourierTracker extends CourierPortalTracker {
  constructor(options: ConstructorParameters<typeof CourierPortalTracker>[1] = {}) { super(INTER_COURIER, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new InterCourierTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
