import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { trustingIntermediates } from '../../core/transport/intermediates.js';
import { DIGICERT_GLOBAL_G2_CA1 } from '../diakinisis/certificate.js';
import { CARRIER, normalizeTritonNumber, parseTritonPage, PROVIDER, TRITON_MAX_BYTES } from './parser.js';

export { normalizeTritonNumber, parseTritonPage } from './parser.js';

/** The track and trace the public form submits to; it answers on the same address for every number. */
export const TRITON_LOOKUP = 'https://login.tritonexpress.co.za/triton/trackit';
const FORM = 'https://login.tritonexpress.co.za/quicktrack.html';
const REDIRECTS = [301, 302, 303, 307, 308];
// The tracker's host sends its certificate without DigiCert's intermediate, which Node does not fetch itself.
const trusting = trustingIntermediates([DIGICERT_GLOBAL_G2_CA1]);
// Bot checks a CDN or a cloud firewall could put in place of the page.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access Denied)|Incapsula/i;

/**
 * The lookup's address for one waybill, as the public form sends it: the form's hidden public user and level go
 * with it, and the tracker fails with HTTP 500 without them.
 */
export function tritonLookupUrl(number: string): string {
  return `${TRITON_LOOKUP}?${new URLSearchParams({ waybillNo: number, pUser: 'PUBLIC', pLevel: 'P' })}`;
}

export class TritonExpressTracker {
  readonly #fetcher: typeof fetch;

  /** The tracker is read trusting the intermediate its certificate needs, over the global fetch or a host's own fetcher. */
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    this.#fetcher = trusting(options.fetcher);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeTritonNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(tritonLookupUrl(number), { method: 'GET', signal,
        headers: { Accept: 'text/html,application/xhtml+xml', Referer: FORM, 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, fetcher: this.#fetcher, maxBytes: TRITON_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 403, 404, 410, 429, 500, 502, 503] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      // The page declares ISO-8859-1, which browsers read as Windows-1252.
      const body = decodeText(bytes, 'windows-1252');
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Triton Express answered with a browser check');
      // An unknown number is HTTP 200 too; anything else is an outage or a moved route.
      if (response.status !== 200) throw new TransportError(PROVIDER, 'Triton Express tracking lookup is unavailable', { status: response.status });
      return parseTritonPage(body, number);
    };
    // A request that fails to reach the site, or hangs, gets one more try: the first gets half of the budget, so the
    // retry fits in the rest.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new TritonExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeTritonNumber(number))),
  };
};
