import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeTeleportNumber, parseTeleportReply, PROVIDER, TELEPORT_MAX_BYTES } from './parser.js';

export { normalizeTeleportNumber, parseTeleportReply, TELEPORT_CODES, teleportRowKey } from './parser.js';

/** The tracking page's site, which the service requires as the request's origin. */
export const TELEPORT_ORIGIN = 'https://www.teleport.asia';
/** The service the page posts its numbers to. */
export const TELEPORT_LOOKUP = 'https://global-api.teleport.asia/one-teleport-web-composite/api/v1/parcels/tracking';
// A bot check a host or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*Attention Required/i;

/** One lookup as the page makes it, for one number. Only HTTP 200 is an answer. */
async function readTeleport(number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(TELEPORT_LOOKUP, {
    method: 'POST', signal, body: JSON.stringify({ tracking_numbers: [number] }),
    headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', 'Content-Language': 'en',
      Origin: TELEPORT_ORIGIN, Referer: `${TELEPORT_ORIGIN}/`, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, fetcher: options.fetcher, maxBytes: TELEPORT_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503, 504] });
  const body = decodeText(bytes, 'utf-8');
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  if (response.status === 429) throw new RateLimitedError(PROVIDER);
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  return parseTeleportReply(body, number);
}

export class TeleportTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeTeleportNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readTeleport(number, this.options, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'teleport', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new TeleportTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'teleport', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeTeleportNumber(number))),
  };
};
