import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, normalizePalletOnlineNumber, PALLETONLINE_MAX_BYTES, parsePalletOnline, PROVIDER } from './parser.js';

export { normalizePalletOnlineNumber, parsePalletOnline } from './parser.js';

export const PALLETONLINE_ORIGIN = 'https://palletonline.co.uk';
const REDIRECTS = [301, 302, 303, 307, 308];
const GONE = [404, 410];
const DEFAULT_BUDGET_MS = 15_000;
// The booking reference the tracker sends an order ID on to: "BOO-917942-684".
const BOOKING = /^BOO-\d{1,10}-\d{1,6}$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|\/cdn-cgi\/challenge-platform\/|_Incapsula_Resource|<title>\s*(?:Just a moment|Attention Required|Access Denied)/i;

/** The tracker's address for one order ID, which answers with a redirect. */
export function palletOnlineLookupUrl(id: string): string {
  return `${PALLETONLINE_ORIGIN}/track?${new URLSearchParams({ tn: id })}`;
}

/** The order page of one booking. */
export function palletOnlineOrderUrl(booking: string): string {
  return `${PALLETONLINE_ORIGIN}/track-order-details?${new URLSearchParams({ ref: booking })}`;
}

/**
 * Where the tracker sends an order ID: its booking's order page, or back to the form with
 * `errors=invalid_reference` for an ID it does not have. Anything else is not an answer.
 */
export function palletOnlineBooking(location: string | null): string {
  if (!location) throw new SchemaError(PROVIDER, 'PalletOnline redirected the lookup without an address');
  let target: URL;
  try {
    target = new URL(location, `${PALLETONLINE_ORIGIN}/track`);
  } catch {
    throw new SchemaError(PROVIDER, 'PalletOnline redirected the lookup to an invalid address');
  }
  if (!['palletonline.co.uk', 'www.palletonline.co.uk'].includes(target.hostname) || target.protocol !== 'https:') {
    throw new SchemaError(PROVIDER, 'PalletOnline redirected the lookup to another site');
  }
  if (target.pathname === '/track') {
    if (target.searchParams.get('errors') === 'invalid_reference') throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'PalletOnline sent the lookup back to its form');
  }
  const booking = target.searchParams.get('ref') ?? '';
  if (target.pathname !== '/track-order-details' || !BOOKING.test(booking)) {
    throw new SchemaError(PROVIDER, 'PalletOnline redirected the lookup somewhere other than an order page');
  }
  return booking;
}

/** A page that is neither a redirect nor the order page: a bot check, an outage or a changed site. */
function unexpected(status: number, body: string, what: string): never {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'PalletOnline answered with a verification page', { status });
  if (status !== 200) throw new TransportError(PROVIDER, `PalletOnline's ${what} is unavailable`, { status });
  throw new SchemaError(PROVIDER, `PalletOnline answered with something other than its ${what}`);
}

export class PalletOnlineTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const id = normalizePalletOnlineNumber(raw);
    // An attempt that fails to reach the tracker, or hangs, gets one more: the first gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.attempt(id, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.attempt(id, signal, remainingMs)),
    ]);
  }

  /** One lookup as the tracker makes it: the order ID, then the order page it redirects to. No session or CAPTCHA. */
  private async attempt(id: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    // A request left without time fails as a timeout, which the retry can recover.
    const left = () => Math.max(1, Math.floor(deadline - performance.now()));
    const headers = { 'User-Agent': userAgentOf(this.options.userAgent), Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-GB,en;q=0.9' };
    const options = { provider: PROVIDER, redirect: 'manual' as const, fetcher: this.options.fetcher, maxBytes: PALLETONLINE_MAX_BYTES,
      allowHttpStatuses: [...REDIRECTS, ...GONE] };

    const lookup = await fetchBounded(palletOnlineLookupUrl(id), { method: 'GET', signal, headers }, { ...options, timeoutMs: left() });
    if (!REDIRECTS.includes(lookup.response.status)) unexpected(lookup.response.status, decodeText(lookup.bytes), 'tracker');
    const booking = palletOnlineBooking(lookup.response.headers.get('location'));
    signal.throwIfAborted();

    const order = await fetchBounded(palletOnlineOrderUrl(booking), { method: 'GET', signal, headers }, { ...options, timeoutMs: left() });
    const page = decodeText(order.bytes);
    if (order.response.status !== 200) unexpected(order.response.status, page, 'order page');
    return parsePalletOnline(page, id);
  }
}

// No recognition: an order ID's letter and eight digits are DTDC's waybill shape too.
export const adapter: AdapterFactory = (environment) => {
  const tracker = new PalletOnlineTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
