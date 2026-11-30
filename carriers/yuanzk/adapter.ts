import { accepted, recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { TrackingByNosTracker } from '../cttyex/adapter.js';
import { YUANZK, normalizeYuanzkNumber } from './parser.js';

export { YUANZK_API, normalizeYuanzkNumber, parseYuanzk } from './parser.js';

export class YuanzkTracker extends TrackingByNosTracker {
  constructor(options: ConstructorParameters<typeof TrackingByNosTracker>[1] = {}) { super(YUANZK, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new YuanzkTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'yuanzk', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeYuanzkNumber(number))),
  };
};
