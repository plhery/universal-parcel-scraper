import type { AdapterFactory } from '../../core/adapter/index.js';
import { HispapostTracker, type HispapostSite } from '../hispapost/adapter.js';

/** Akropost's tracking page: Hispapost's tracking app with Akropost's logo, on Akropost's host. */
export const AKROPOST_TRACKING = 'https://intranet.akropost.com/tracking';
export const PROVIDER = 'Akropost';
const AKROPOST: HispapostSite = { carrier: 'akropost', provider: PROVIDER, url: AKROPOST_TRACKING };

/** Hispapost's reader, on Akropost's host and under Akropost's name. */
export class AkropostTracker extends HispapostTracker {
  constructor(options: ConstructorParameters<typeof HispapostTracker>[0] = {}) { super(options, AKROPOST); }
}

// No recognition: the tracker answers Hispapost's barcodes too, and Akropost's look the same.
export const adapter: AdapterFactory = (environment) => {
  const tracker = new AkropostTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'akropost', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
