import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, IndeterminateError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import {
  bookingNotFound, bookingReference, guestToken, normalizeSwissWorldCargoNumber, parseSwissWorldCargo, PROVIDER, readJson,
  SWISS_WORLDCARGO_MAX_BYTES,
} from './parser.js';

/** SWISS WorldCargo's Offer and Order portal, over HTTPS. */
export const SITE = 'https://offerandorder.swissworldcargo.com';
export const PAGE = `${SITE}/app/offerandorder/`;
export const SIGN_IN = `${SITE}/api/uaa/guest/oauth/token?productName=offerandorder`;
export const ORDERS = `${SITE}/api/order/services/cargo/v1/orders/`;
// The portal's script signs every visitor in as this public guest client, with an empty secret, and names
// its tenant and application on each request: without the application the order search fails.
const GUEST = { tenant: 'LX', client_id: 'mercator', client_secret: '' };
const PORTAL_HEADERS = { 'x-tenant': 'LX', 'app-id': 'OO002' };
const VERIFICATION = /<title>\s*(?:Access Denied|Just a moment|Attention Required|Request Rejected)|cf-chl|_Incapsula_Resource|\/_sec\/cp_challenge/i;
const MOVED = [301, 302, 303, 307, 308];
// Read here rather than by the shared HTTP error, which would take a 404 or a 410 for a missing waybill.
const ANSWERED = [...MOVED, 400, 401, 403, 404, 405, 410];

type Init = RequestInit & { headers: Record<string, string> };

const readJsonOrNull = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
};

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The guest sign-in, the order search and the booking, as the Search & Track box makes them. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    const userAgent = userAgentOf(this.options.userAgent);
    const request = async (url: string, init: Init) => {
      signal.throwIfAborted();
      const left = Math.floor(deadline - performance.now());
      if (left <= 0) throw new BudgetExceededError(PROVIDER, timeoutMs);
      // The shared diagnostics redact the bearer header.
      const { response, bytes } = await fetchBounded(url, {
        ...init, signal,
        headers: { Accept: 'application/json, text/plain, */*', Referer: PAGE, 'User-Agent': userAgent, ...PORTAL_HEADERS, ...init.headers },
      }, { provider: PROVIDER, fetcher: this.options.fetcher, timeoutMs: left, maxBytes: SWISS_WORLDCARGO_MAX_BYTES, redirect: 'manual',
        allowHttpStatuses: ANSWERED });
      const body = decodeText(bytes, 'utf-8');
      if (response.status === 403 || VERIFICATION.test(body)) throw new ChallengeError(PROVIDER, 'SWISS WorldCargo refused the request');
      // A 401 is the public guest client or its token turned down, and a redirect a moved service.
      if (response.status === 401) throw new SchemaError(PROVIDER, 'SWISS WorldCargo refused its guest sign-in');
      if (MOVED.includes(response.status)) throw new TransportError(PROVIDER, 'SWISS WorldCargo moved its portal', { status: response.status });
      return { status: response.status, body };
    };
    const moved = (status: number) => new TransportError(PROVIDER, 'SWISS WorldCargo no longer serves its Search & Track there', { status });

    const session = await request(SIGN_IN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(GUEST).toString(),
    });
    if (session.status !== 200) throw moved(session.status);
    const authorization = `Bearer ${guestToken(readJson(session.body))}`;

    const search = await request(`${ORDERS}actions/search?view=summary`, {
      method: 'POST',
      headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderFilter: { airCapacity: { documentNumbers: [number], includeItinerary: false } },
        pageRequest: { page: 1, pageSize: 10 },
      }),
    });
    // The page words it "There is no matching result found for your shipment reference."
    if (search.status === 404 && bookingNotFound(readJsonOrNull(search.body))) {
      throw new NotFoundError(PROVIDER, 'SWISS WorldCargo has no booking for this air waybill');
    }
    if (search.status !== 200) throw moved(search.status);
    const reference = bookingReference(readJson(search.body), number);

    const booking = await request(`${ORDERS}b${reference}`, { headers: { Authorization: authorization } });
    // The portal answers a booking it cannot open with HTTP 400 or 404, though its search named it.
    if (booking.status === 400 || booking.status === 404) throw new IndeterminateError(PROVIDER, 'SWISS WorldCargo found the booking but did not open it');
    if (booking.status !== 200) throw moved(booking.status);
    return parseSwissWorldCargo(readJson(booking.body), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSwissWorldCargoNumber(raw);
    // A lookup that fails to reach the portal, or hangs, gets one more try with a new guest session: the first gets half of the budget.
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeSwissWorldCargoNumber(number))),
  };
};
