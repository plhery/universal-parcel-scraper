import { accepted, recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { GetOnlineTracker } from '../skynet-worldwide/getonline.js';
import { normalizeRafNumber, RAF } from './parser.js';

export class RafTracker extends GetOnlineTracker {
  constructor(options: ConstructorParameters<typeof GetOnlineTracker>[1] = {}) { super(RAF, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new RafTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'raf-ph', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeRafNumber(number))),
  };
};
