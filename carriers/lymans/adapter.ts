import { accepted, recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { GetOnlineTracker } from '../skynet-worldwide/getonline.js';
import { normalizeLymansNumber, LYMANS } from './parser.js';

export class LymansTracker extends GetOnlineTracker {
  constructor(options: ConstructorParameters<typeof GetOnlineTracker>[1] = {}) { super(LYMANS, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new LymansTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'lymans', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeLymansNumber(number))),
  };
};
