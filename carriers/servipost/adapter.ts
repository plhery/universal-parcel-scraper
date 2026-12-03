import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeServipostNumber, parseServipostUpdate, PROVIDER, readServipostForm, SERVIPOST_MAX_BYTES } from './parser.js';

/** ServiPost's tracking page and the Livewire route its form posts to, over HTTPS. */
export const PAGE = 'https://localizador.servipost.es/localizador';
export const UPDATE = 'https://localizador.servipost.es/livewire/update';
const ORIGIN = 'https://localizador.servipost.es';
// The page's session: Laravel's CSRF cookie and the session it checks the form's token against.
const SESSION = /^(?:XSRF-TOKEN|localizador_session)=[^\s;,]{1,2048}/;

/** The same failure without the request and response details fetchBounded attaches: they hold the session cookie. */
function withoutSession(error: unknown): unknown {
  if (error instanceof UpstreamHttpError) return new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
  if (error instanceof UpstreamNetworkError) return new UpstreamNetworkError(error.provider, error.cause);
  return error;
}

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The page's form state, then the form's update with the code, in the page's session. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    const left = () => Math.max(1, Math.floor(deadline - performance.now()));
    const userAgent = userAgentOf(this.options.userAgent);
    const options = { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: SERVIPOST_MAX_BYTES, redirect: 'manual' as const,
      allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 405, 410, 419, 429] };
    try {
      const page = await fetchBounded(PAGE, { signal, headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'User-Agent': userAgent } }, { ...options, timeoutMs: left() });
      if (page.response.status === 429) throw new RateLimitedError(PROVIDER);
      if (page.response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: page.response.status });
      const form = readServipostForm(decodeText(page.bytes, 'utf-8'));
      const cookie = page.response.headers.getSetCookie().map((header) => SESSION.exec(header)?.[0]).filter(Boolean).join('; ');
      signal.throwIfAborted();
      const { response, bytes } = await fetchBounded(UPDATE, {
        method: 'POST',
        signal,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Origin: ORIGIN, Referer: PAGE, 'User-Agent': userAgent,
          'X-Livewire': '1', ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify({ _token: form.token, components: [{ snapshot: form.snapshot, updates: { 'data.localizador': number },
          calls: [{ path: '', method: 'submit', params: [] }] }] }),
      }, { ...options, timeoutMs: left() });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      // 419 is an expired session; a redirect, a refusal or a missing route is a moved service, not a missing parcel.
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
      return parseServipostUpdate(decodeText(bytes, 'utf-8'), number);
    } catch (error) {
      throw withoutSession(error);
    }
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeServipostNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'servipost', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'servipost', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeServipostNumber(number))),
  };
};
