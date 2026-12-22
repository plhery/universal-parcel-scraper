import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import {
  NINETYNINE_MAX_BYTES, normalizeNinetynineNumber, parseNinetynine, parseNinetynineSummary, PROVIDER, readNinetynineReply,
} from './parser.js';

/** 99minutos's tracker, a React Router site. */
export const NINETYNINE_ORIGIN = 'https://tracking.99minutos.com';
const REDIRECTS = [301, 302, 303, 307, 308];
// A challenge page, which can come instead of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required)/i;

/** The data address of a guía's page, which its search form posts to. */
export const ninetynineLookupUrl = (number: string) => `${NINETYNINE_ORIGIN}/search/${number}.data`;

export class NinetynineTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeNinetynineNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      // The page's own search: its form's intent and the guía.
      const { response, bytes } = await fetchBounded(ninetynineLookupUrl(number), { method: 'POST', signal, headers: {
        Accept: '*/*', 'User-Agent': userAgentOf(this.options.userAgent), Origin: NINETYNINE_ORIGIN, Referer: `${NINETYNINE_ORIGIN}/`,
      }, body: new URLSearchParams({ intent: 'search', guides: number }) },
      { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: NINETYNINE_MAX_BYTES, redirect: 'manual',
        fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 404] });
      // An unknown guía is HTTP 200; a redirect or a missing route is a moved page.
      if (response.status !== 200) throw new TransportError(PROVIDER, '99minutos tracking search is unavailable', { status: response.status });
      const body = decodeText(bytes);
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, '99minutos answered with a browser challenge');
      const detail = readNinetynineReply(body, number);
      return parseNinetynine(parseNinetynineSummary(detail.order, number), detail.history, number);
    };
    // A request that fails to reach 99minutos, or hangs, gets one more try: the
    // first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: '99minutos', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new NinetynineTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: '99minutos', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeNinetynineNumber(number))),
  };
};
