import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { JP_HOME_MAX_BYTES, normalizeJpHomeNumber, normalizeJpHomePostcode, parseJpHome, PROVIDER, readJpHomeOrder } from './parser.js';

/** The service the tracking page's form asks. */
export const JP_HOME_SERVICE = 'https://jphome.eu/wp-json/jph/v1/tracking';

const REDIRECTS = [301, 302, 303, 307, 308];
const JSON_TYPE = /^application\/json\b/i;
const DEFAULT_BUDGET_MS = 20_000;

export class JpHomeTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, postcode: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(JP_HOME_SERVICE, { method: 'POST', signal,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': userAgentOf(this.options.userAgent) },
      body: JSON.stringify({ reference: number, zipcode: postcode }) },
    { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: JP_HOME_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 400, 403, 404] });
    if (response.status === 403) throw new ChallengeError(PROVIDER, 'JP HOME refused the lookup', { status: 403 });
    if (REDIRECTS.includes(response.status)) throw new TransportError(PROVIDER, 'JP HOME moved its tracking service', { status: response.status });
    if (!JSON_TYPE.test(response.headers.get('content-type') ?? '')) throw new SchemaError(PROVIDER, 'JP HOME answered with a page');
    return parseJpHome(readJpHomeOrder(decodeText(bytes), response.status, number));
  }

  async fetch(raw: string, rawPostcode: string | null | undefined, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeJpHomeNumber(raw);
    // Without the postcode the service refuses every lookup, so no request is made.
    const postcode = normalizeJpHomePostcode(rawPostcode);
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, postcode, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, postcode, signal, remainingMs)),
    ]);
  }
}

// No recognition: every lookup needs the postcode, and an unknown number and a wrong postcode get
// the same answer.
export const adapter: AdapterFactory = (environment) => {
  const tracker = new JpHomeTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, input.postcode, context),
  };
};
