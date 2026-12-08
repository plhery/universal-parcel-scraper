import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { NATIONEX_MAX_BYTES, nationexMissing, normalizeNationexNumber, parseNationex, PROVIDER } from './parser.js';

// The service Nationex's tracker asks for the number in its address.
export const NATIONEX_ENDPOINT = 'https://nationex.com/api/tracking/';
const REDIRECTS = [301, 302, 303, 307, 308];
// HTTP 404 is a missing shipment only with the site's message for one; a
// missing route of the site, or a service taken down, is not.
const GONE = [404, 410];
// Cloudflare's challenge page, which can come instead of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required)/i;

/** The tracker's request for a number, with its English wording. */
export function nationexTrackingUrl(raw: string): string {
  return `${NATIONEX_ENDPOINT}${encodeURIComponent(normalizeNationexNumber(raw))}?language=en`;
}

/** A body read as JSON, or undefined when it is not JSON. */
function readJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(decodeText(bytes));
  } catch {
    return undefined;
  }
}

export class NationexTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const url = nationexTrackingUrl(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      // The tracker sends the same plain GET, without a cookie; only an owner's
      // link adds a key, which a lookup by number does not have.
      const { response, bytes } = await fetchBounded(url, { method: 'GET', signal, headers: {
        Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: NATIONEX_MAX_BYTES, redirect: 'manual',
        allowHttpStatuses: [...REDIRECTS, ...GONE], fetcher: this.options.fetcher });
      if (REDIRECTS.includes(response.status)) throw new IndeterminateError(PROVIDER, 'Nationex moved its tracking service');
      if (GONE.includes(response.status)) {
        if (response.status === 404 && nationexMissing(readJson(bytes))) throw new NotFoundError(PROVIDER);
        throw new TransportError(PROVIDER, 'Nationex tracking service is unavailable');
      }
      const body = decodeText(bytes);
      let reply: unknown;
      try {
        reply = JSON.parse(body);
      } catch (error) {
        if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Nationex answered with a browser challenge', { cause: error });
        throw new SchemaError(PROVIDER, 'Nationex returned a reply that is not JSON', { cause: error });
      }
      return parseNationex(reply, raw);
    };
    // A request that fails to reach Nationex, or hangs, gets one more try: the
    // first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'nationex', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new NationexTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'nationex', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeNationexNumber(number))),
  };
};
