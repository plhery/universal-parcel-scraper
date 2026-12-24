import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded } from '../../core/transport/boundedFetch.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { userAgentOf } from '../../core/transport/userAgent.js';
import { MAKIZTO_MAX_BYTES, normalizeMakiztoNumber, parseMakiztoReply, PROVIDER } from './parser.js';

/** The tracking app, a page on Bolt's hosting, and the Supabase project it reads. */
export const APP = 'https://makizto-track-and-tr-bbgb.bolt.host/';
export const PROJECT = 'https://zcyasestdolldxlhtrrw.supabase.co';
// The project's public anon key, the same for every visitor of the tracking app, which ships it in its script.
export const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpjeWFzZXN0ZG9sbGR4bGh0cnJ3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzYxMzcwNzYsImV4cCI6MjA5MTcxMzA3Nn0.R1o0RaLvz5jJeO857EWBnrz1Rnq66Yor9iRKIQAbxBE'; // gitleaks:allow
// The fields the tracking page shows: not the phone numbers, the sender or the staff's notes, which the row holds too.
const FIELDS = 'tracking_number,status,expected_delivery_date,recipient_name,destination_address,delivered_by,status_history(status,created_at)';

export function lookupUrl(number: string): string {
  const query = new URLSearchParams({ select: FIELDS, tracking_number: `eq.${number}` });
  return `${PROJECT}/rest/v1/shipments?${query.toString()}`;
}

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeMakiztoNumber(raw);
    const userAgent = userAgentOf(this.options.userAgent);

    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(lookupUrl(number), {
        signal, headers: { Accept: 'application/json', apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}`,
          Origin: APP.slice(0, -1), Referer: APP, 'User-Agent': userAgent },
      }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: MAKIZTO_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 429, 500, 502, 503, 504] });
      signal.throwIfAborted();
      if (response.status === 429) throw new RateLimitedError(PROVIDER, retryAfterMs(response.headers.get('retry-after')));
      // A refused key or a query the project no longer answers is a tracker out of service, never an absent shipment.
      if (response.status === 403 && response.headers.get('cf-mitigated') === 'challenge') {
        throw new ChallengeError(PROVIDER, `${PROVIDER} asked for a verification`, { status: 403 });
      }
      if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking is unavailable`, { status: response.status });
      let body: unknown;
      try { body = JSON.parse(decodeText(bytes, 'utf-8')); } catch { throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`); }
      return parseMakiztoReply(body, number);
    };

    return runSteps({ carrier: 'makizto', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      // A lookup that fails to reach the project, or hangs, gets one more try: the first gets half of the budget.
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'makizto', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
