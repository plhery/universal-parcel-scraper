import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import {
  bookingNotFound, bookingReference, guestToken, normalizeWaybill, parseBooking, parseSearchedMilestone, PORTAL_MAX_BYTES, readJson, swissPortal, type OfferAndOrderPortal,
} from './parser.js';

const SIGN_IN = '/api/uaa/guest/oauth/token?productName=offerandorder';
const ORDERS = '/api/order/services/cargo/v1/orders/';
// The portal's script signs every visitor in as this public guest client, with an empty secret, and names
// its tenant and application on each request: without the application SWISS's order search fails.
const GUEST = { client_id: 'mercator', client_secret: '' };
const APPLICATION = 'OO002';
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
  constructor(private readonly portal: OfferAndOrderPortal, private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The guest sign-in, the order search and the booking, as the Search & Track box makes them. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { portal } = this;
    const { provider, name, site, tenant } = portal;
    const deadline = performance.now() + timeoutMs;
    const userAgent = userAgentOf(this.options.userAgent);
    const request = async (path: string, init: Init) => {
      signal.throwIfAborted();
      const left = Math.floor(deadline - performance.now());
      if (left <= 0) throw new BudgetExceededError(provider, timeoutMs);
      // The shared diagnostics redact the bearer header.
      const { response, bytes } = await fetchBounded(`${site}${path}`, {
        ...init, signal,
        headers: { Accept: 'application/json, text/plain, */*', Referer: `${site}/app/offerandorder/`, 'User-Agent': userAgent, 'x-tenant': tenant, 'app-id': APPLICATION, ...init.headers },
      }, { provider, fetcher: this.options.fetcher, timeoutMs: left, maxBytes: PORTAL_MAX_BYTES, redirect: 'manual',
        allowHttpStatuses: ANSWERED });
      const body = decodeText(bytes, 'utf-8');
      if (response.status === 403 || VERIFICATION.test(body)) throw new ChallengeError(provider, `${name} refused the request`);
      // A 401 is the public guest client or its token turned down, and a redirect a moved service.
      if (response.status === 401) throw new SchemaError(provider, `${name} refused its guest sign-in`);
      if (MOVED.includes(response.status)) throw new TransportError(provider, `${name} moved its portal`, { status: response.status });
      return { status: response.status, body };
    };
    const moved = (status: number) => new TransportError(provider, `${name} no longer serves its Search & Track there`, { status });

    const session = await request(SIGN_IN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ tenant, ...GUEST }).toString(),
    });
    if (session.status !== 200) throw moved(session.status);
    const authorization = `Bearer ${guestToken(readJson(session.body, portal), portal)}`;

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
      throw new NotFoundError(provider, `${name} has no booking for this air waybill`);
    }
    if (search.status !== 200) throw moved(search.status);
    const listed = readJson(search.body, portal);
    const reference = bookingReference(listed, number, portal);

    const booking = await request(`${ORDERS}b${reference}`, { headers: { Authorization: authorization } });
    // The portal answers a booking it does not open with HTTP 400 or 404, though its search named it: SWISS's page asks
    // for a reCAPTCHA there. The search holds the latest milestone.
    if (booking.status === 400 || booking.status === 404) return parseSearchedMilestone(listed, number, portal);
    if (booking.status !== 200) throw moved(booking.status);
    return parseBooking(readJson(booking.body, portal), number, portal);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeWaybill(raw, this.portal);
    // A lookup that fails to reach the portal, or hangs, gets one more try with a new guest session: the first gets half of the budget.
    return runSteps({ carrier: this.portal.provider, budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

/** The adapter of an airline that runs the portal under its own site and tenant. */
export function createOfferAndOrderAdapter(portal: OfferAndOrderPortal): AdapterFactory {
  return (environment) => {
    const tracker = new Tracker(portal, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: portal.provider, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => normalizeWaybill(number, portal))),
    };
  };
}

export const adapter = createOfferAndOrderAdapter(swissPortal);
