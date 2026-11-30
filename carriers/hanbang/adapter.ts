import { accepted, recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { TrackingByNosTracker } from '../cttyex/adapter.js';
import { HANBANG, normalizeHanbangNumber } from './parser.js';

export { HANBANG_API, normalizeHanbangNumber, parseHanbang } from './parser.js';

export class HanbangTracker extends TrackingByNosTracker {
  constructor(options: ConstructorParameters<typeof TrackingByNosTracker>[1] = {}) { super(HANBANG, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HanbangTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'hanbang', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeHanbangNumber(number))),
  };
};
