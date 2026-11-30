import { accepted, recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { GetOnlineTracker } from '../skynet-worldwide/getonline.js';
import { normalizeCristaoNumber, CRISTAO } from './parser.js';

export class CristaoTracker extends GetOnlineTracker {
  constructor(options: ConstructorParameters<typeof GetOnlineTracker>[1] = {}) { super(CRISTAO, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CristaoTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'cristao-shipping', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeCristaoNumber(number))),
  };
};
