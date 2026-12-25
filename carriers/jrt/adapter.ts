import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { HualeiTracker } from '../gzyl/hualei.js';
import { dateJrtRows, JRT } from './parser.js';

// JRT's own number copied without its letters: the tracker is asked for the number as it holds it.
const BARE = /^000\d{7}MM$/i;
const withLetters = (raw: string): string => {
  const typed = raw.replace(/\s+/g, '');
  return BARE.test(typed) ? `JRT${typed.toUpperCase()}` : raw;
};

export class JrtTracker extends HualeiTracker {
  constructor(options: ConstructorParameters<typeof HualeiTracker>[1] = {}) { super(JRT, options); }

  override async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = withLetters(raw);
    const result = dateJrtRows(await super.fetch(number, context));
    return number === raw ? result : { canonical_tracking_number: number, ...result };
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new JrtTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'jrt', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
