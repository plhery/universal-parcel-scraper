import { accepted, recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { TrackingByNosTracker } from '../cttyex/adapter.js';
import { CCE_EXPRESS, normalizeCceExpressNumber } from './parser.js';

export { CCE_EXPRESS_API, normalizeCceExpressNumber, parseCceExpress } from './parser.js';

export class CceExpressTracker extends TrackingByNosTracker {
  constructor(options: ConstructorParameters<typeof TrackingByNosTracker>[1] = {}) { super(CCE_EXPRESS, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CceExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'cce-express', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeCceExpressNumber(number))),
  };
};
