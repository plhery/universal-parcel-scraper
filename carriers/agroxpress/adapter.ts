import type { AdapterFactory } from '../../core/adapter/index.js';
import { DelyvaTracker } from '../babyxpress/delyva.js';
import { AGROXPRESS, PROVIDER } from './parser.js';

export { normalizeAgroXpressNumber, parseAgroXpress } from './parser.js';

export const adapter: AdapterFactory = (environment) => {
  const tracker = new DelyvaTracker(AGROXPRESS, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
