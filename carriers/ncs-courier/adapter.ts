import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, NCS_MAX_BYTES, normalizeNcsNumber, parseNcsCardReply, parseNcsGeneralReply, PROVIDER } from './parser.js';

export { normalizeNcsNumber, parseNcsCardReply, parseNcsGeneralReply } from './parser.js';
export { ncsStage } from './status.js';

const ORIGIN = 'https://ncskurir.com';
/** The card tracker's page, which posts the waybill to its service. */
export const NCS_CARD_PAGE = `${ORIGIN}/ncskurir/cardTrack`;
export const NCS_CARD_LOOKUP = `${ORIGIN}/ncskurir/cardTrackingAPI`;
/** The general tracker's page and the service it asks. */
export const NCS_GENERAL_PAGE = `${ORIGIN}/ncskurir/track`;
export const ncsGeneralLookup = (number: string) => `${ORIGIN}/ncskurir/home/ajaxTracking?${new URLSearchParams({ awb: number })}`;
const REDIRECTS = [301, 302, 303, 307, 308];
const DEFAULT_BUDGET_MS = 20_000;
// The card tracker gets this share of a read; the general tracker, asked only when it misses, the rest.
const CARD_SHARE = 0.6;

type Options = { fetcher?: typeof fetch; userAgent?: string };

/** One request as the page makes it. Only HTTP 200 is an answer; a redirect or a 404 is a moved route. */
async function ask(url: string, init: Omit<RequestInit, 'signal'> & { headers: Record<string, string> }, signal: AbortSignal,
  options: Options, timeoutMs: number): Promise<string> {
  const { response, bytes } = await fetchBounded(url, { ...init, signal, headers: { ...init.headers, 'User-Agent': userAgentOf(options.userAgent) } },
    { provider: PROVIDER, fetcher: options.fetcher, maxBytes: NCS_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 404, 410] });
  if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking service moved`, { status: response.status });
  return decodeText(bytes);
}

/** The card tracker, then the general tracker when the card tracker does not hold the waybill. */
async function readNcs(number: string, options: Options, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const deadline = Date.now() + timeoutMs;
  const card = await ask(NCS_CARD_LOOKUP, {
    method: 'POST', body: JSON.stringify({ Awb: number }),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Origin: ORIGIN, Referer: NCS_CARD_PAGE },
  }, signal, options, timeoutMs * CARD_SHARE);
  const answer = parseNcsCardReply(card, number);
  if (answer.found) return answer.found;
  const general = await ask(ncsGeneralLookup(number), {
    method: 'GET', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest', Referer: NCS_GENERAL_PAGE },
  }, signal, options, deadline - Date.now());
  return parseNcsGeneralReply(general);
}

export class NcsTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeNcsNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readNcs(number, this.options, signal, timeoutMs);
    // A read that fails to reach the trackers, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new NcsTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return { id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'], track: (input, context) => tracker.fetch(input.number, context) };
};
