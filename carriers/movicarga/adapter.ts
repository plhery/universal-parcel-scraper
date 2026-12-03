import { accepted, recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { FarEyeTracker } from '../e24metro-ca/fareye.js';
import { CARRIER, MOVICARGA_TENANT, normalizeMovicargaNumber } from './parser.js';

export { normalizeMovicargaNumber, parseMovicarga } from './parser.js';

export const adapter: AdapterFactory = (environment) => {
  const tracker = new FarEyeTracker(MOVICARGA_TENANT, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeMovicargaNumber(number))),
  };
};
