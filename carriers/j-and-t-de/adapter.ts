import { accepted, readerLanguage, type AdapterFactory } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { PostcodePoints } from '../../core/runner/postcodePoint.js';
import type { StepRecorder } from '../../core/telemetry/index.js';
import { jAndTAdapter, JAndTTracker } from '../j-and-t-au/official.js';
import { J_AND_T_DE_LANGUAGES, jAndTDeWorded } from './language.js';
import { J_AND_T_DE, normalizeJAndTDeNumber } from './parser.js';
import { jAndTDePostcode, readJAndTDeStation, withJAndTDeHours } from './station.js';

/** The lookup the tracking page on www.jtexpress.de makes for the waybills typed in. */
export const J_AND_T_DE_API = J_AND_T_DE.api;

export class JAndTDeTracker extends JAndTTracker {
  constructor(options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    super(J_AND_T_DE, options);
  }
}

const tracked = jAndTAdapter(J_AND_T_DE);
const stations = new PostcodePoints();

/**
 * The shared J&T adapter, asking in English, with the scans worded for the reader (`jAndTDeWorded`) and, for the
 * recipient's postcode, the pickup point where the parcel waits and its hours.
 */
export const adapter: AdapterFactory = (environment) => {
  const english = tracked(environment);
  return {
    ...english,
    track: async (input, context) => {
      const started = performance.now();
      const number = normalizeJAndTDeNumber(input.number);
      const history = await english.track({ ...input, number }, context);
      const { signal } = context ?? {};
      const result = await stations.add(history, { number, postcode: jAndTDePostcode(input.postcode), signal,
        remainingMs: (context?.budgetMs ?? 15_000) - (performance.now() - started) },
      (postcode, timeoutMs) => readJAndTDeStation(number, postcode, { fetcher: environment.fetcher, userAgent: environment.userAgent, signal, timeoutMs }));
      const worded = jAndTDeWorded(withJAndTDeHours(result), readerLanguage(input, J_AND_T_DE_LANGUAGES) ?? 'en');
      // A waybill typed without the start of its letters is the carrier's under the whole one.
      return number === normalizeTrackingNumber(input.number) ? worded : { ...worded, canonical_tracking_number: number };
    },
    recognize: (number, context) =>
      english.recognize!(accepted(() => normalizeJAndTDeNumber(number)) ? normalizeJAndTDeNumber(number) : number, context),
  };
};
