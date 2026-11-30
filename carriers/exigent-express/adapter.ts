import type { AdapterFactory } from '../../core/adapter/index.js';
import { CourierPortalTracker } from '../logisimple/portal.js';
import { CARRIER, EXIGENT_EXPRESS } from './parser.js';

export class ExigentExpressTracker extends CourierPortalTracker {
  constructor(options: ConstructorParameters<typeof CourierPortalTracker>[1] = {}) { super(EXIGENT_EXPRESS, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ExigentExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
