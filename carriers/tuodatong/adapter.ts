import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import type { CarrierResult } from '../../core/result/index.js';
import { HualeiTracker } from '../gzyl/hualei.js';
import { TUODATONG, tuodatongNumber } from './parser.js';

export class TuodatongTracker extends HualeiTracker {
  constructor(options: ConstructorParameters<typeof HualeiTracker>[1] = {}) { super(TUODATONG, options); }

  override async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = tuodatongNumber(raw);
    if (number === normalizeTrackingNumber(raw)) return super.fetch(raw, context);
    return { canonical_tracking_number: number, ...await super.fetch(number, context) };
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new TuodatongTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'tuodatong', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
