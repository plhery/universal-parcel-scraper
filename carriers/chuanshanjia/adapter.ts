import { accepted, recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { TrackingByNosTracker } from '../cttyex/adapter.js';
import { CHUANSHANJIA, normalizeChuanshanjiaNumber } from './parser.js';

export { CHUANSHANJIA_API, normalizeChuanshanjiaNumber, parseChuanshanjia } from './parser.js';

export class ChuanshanjiaTracker extends TrackingByNosTracker {
  constructor(options: ConstructorParameters<typeof TrackingByNosTracker>[1] = {}) { super(CHUANSHANJIA, options); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ChuanshanjiaTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'chuanshanjia', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeChuanshanjiaNumber(number))),
  };
};
