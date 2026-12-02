import { accepted, recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { retomsToken, RetomsTracker, type RetomsTrackerOptions } from '../kuayuan-express/retoms.js';
import { HUANYI, normalizeHuanyiNumber } from './parser.js';

export { HUANYI_API } from './parser.js';

/** The token the track query page signs a guest's request made at `timestamp` with. */
export const huanyiToken = (timestamp: number): string => retomsToken(HUANYI, timestamp);

export class HuanyiTracker extends RetomsTracker {
  constructor(options: RetomsTrackerOptions = {}) { super(HUANYI, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HuanyiTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'huanyi-international', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeHuanyiNumber(number))),
  };
};
