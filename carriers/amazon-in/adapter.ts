import { recognizeFromLookup, type AdapterFactory } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { AmazonShippingTracker, type AmazonShippingOptions, type AmazonTrackerSite } from '../amazon-shipping/adapter.js';

const PROVIDER = 'Amazon India';
const ORIGIN = 'https://track.amazon.in';

export function normalizeAmazonIndiaTrackingNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^\d{12}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Amazon India tracking numbers have 12 digits');
  return number;
}

const INDIA: AmazonTrackerSite = {
  provider: PROVIDER, normalize: normalizeAmazonIndiaTrackingNumber, origin: () => ORIGIN, timezone: () => 'Asia/Kolkata',
};

/** Amazon Shipping's reader on Amazon's Indian tracker, the only one that holds India's numbers. */
export class AmazonIndiaTracker extends AmazonShippingTracker {
  constructor(options: AmazonShippingOptions = {}) { super(options, INDIA); }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new AmazonIndiaTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return {
    id: 'amazon-in',
    steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context)),
  };
};
