import { accepted, recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { retomsToken, RetomsTracker, type RetomsTrackerOptions } from '../kuayuan-express/retoms.js';
import { TOCINDA, normalizeTocindaNumber } from './parser.js';

export { TOCINDA_API } from './parser.js';

/** The token the track query page signs a guest's request made at `timestamp` with. */
export const tocindaToken = (timestamp: number): string => retomsToken(TOCINDA, timestamp);

export class TocindaTracker extends RetomsTracker {
  constructor(options: RetomsTrackerOptions = {}) { super(TOCINDA, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new TocindaTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'tocinda', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeTocindaNumber(number))),
  };
};
