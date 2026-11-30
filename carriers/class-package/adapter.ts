import type { AdapterFactory } from '../../core/adapter/index.js';
import { CourierPortalTracker } from '../logisimple/portal.js';
import { CARRIER, CLASS_PACKAGE } from './parser.js';

export class ClassPackageTracker extends CourierPortalTracker {
  constructor(options: ConstructorParameters<typeof CourierPortalTracker>[1] = {}) { super(CLASS_PACKAGE, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ClassPackageTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
