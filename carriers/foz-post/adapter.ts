import type { AdapterFactory } from '../../core/adapter/index.js';
import { CourierPortalTracker } from '../logisimple/portal.js';
import { CARRIER, FOZ_POST } from './parser.js';

export class FozPostTracker extends CourierPortalTracker {
  constructor(options: ConstructorParameters<typeof CourierPortalTracker>[1] = {}) { super(FOZ_POST, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new FozPostTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
