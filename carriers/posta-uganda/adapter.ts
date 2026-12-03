import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizePostaUgandaNumber, parsePostaUganda, POSTA_UGANDA_MAX_BYTES, PROVIDER } from './parser.js';

/** The lookup e-Posta's public Mail Tracking page makes. */
export const POSTA_UGANDA_API = 'https://api.prod.epostasys.ug/mail/tracking/';
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or firewall could put in place of the reply.
const CHALLENGE = /<title>\s*(?:Just a moment|Attention Required|Access Denied)|_cf_chl_opt|cf-turnstile|captcha/i;

export function postaUgandaLookupUrl(number: string): string {
  return POSTA_UGANDA_API + encodeURIComponent(number);
}

function json(body: string, status: number): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Posta Uganda answered with a browser check', { cause });
    // A 404 that is not the tracker's reply is a missing route, not a missing item.
    if (status === 404) throw new TransportError(PROVIDER, 'Posta Uganda tracking lookup is unavailable', { status });
    throw new SchemaError(PROVIDER, 'Posta Uganda returned a reply that is not JSON', { cause });
  }
}

export class PostaUgandaTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizePostaUgandaNumber(raw);
    // The page sends the code by PUT, without a body. It needs no account, cookie, token or browser.
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(postaUgandaLookupUrl(number), { method: 'PUT', signal, headers: {
        Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: POSTA_UGANDA_MAX_BYTES,
        redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 404, 429] });
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if (REDIRECTS.includes(response.status)) {
        throw new TransportError(PROVIDER, 'Posta Uganda tracking lookup is unavailable', { status: response.status });
      }
      const body = decodeText(bytes).replace(/^\uFEFF/, '').trim();
      if (!body) throw new IndeterminateError(PROVIDER, 'Posta Uganda returned an empty reply');
      const payload = json(body, response.status);
      // The tracker answers a code it holds nothing for with a 404 and "No Details Found".
      if (response.status === 404 && (!payload || typeof payload !== 'object' || (payload as { data?: unknown }).data)) {
        throw new SchemaError(PROVIDER, 'Posta Uganda returned an unexpected 404');
      }
      return parsePostaUganda(payload, number);
    };
    // A lookup that fails to reach the tracker, or hangs, gets one more try:
    // the first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'posta-uganda', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PostaUgandaTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'posta-uganda', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizePostaUgandaNumber(number))),
  };
};
