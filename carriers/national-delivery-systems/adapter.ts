import type { AdapterFactory } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { classifyWording } from '../../core/status/index.js';
import { TM4WebTracker, type TM4WebSite } from '../maritime-ontario/tm4web.js';

const PROVIDER = 'national-delivery-systems';
// No number of the carrier's is public, so the shape is its trace field's: up to ten letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,10}$/;

/** NDS's TM4Web trace: its own number, `~PTLORDER`, among the form's types in their order. */
export const site: TM4WebSite = {
  carrier: PROVIDER,
  provider: PROVIDER,
  name: 'NDS',
  origin: 'https://ndsweb.tmwcloud.com',
  traceType: '~PTLORDER',
  traceTypes: ['BPTRACE', '~PTLORDER', 'PPTRACE'],
  normalize: (raw) => {
    const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
    if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'NDS tracks its own numbers, up to ten letters and digits');
    return number;
  },
  // Its status codes are unseen: a code the shared wording rules read, as DELIVERED, takes their stage.
  stage: (code) => {
    const worded = classifyWording(code, 'in_transit');
    return worded.source === 'none' ? null : worded;
  },
};

export const adapter: AdapterFactory = (environment) => {
  const tracker = new TM4WebTracker(site, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
