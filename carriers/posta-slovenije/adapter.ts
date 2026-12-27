import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import type { PickupHours } from '../../core/result/pickupHours.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { PointDirectory, withPointAddress } from '../../core/runner/pointDirectory.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { officeHours, POSTA_SLOVENIJE_OFFICES, POSTA_SLOVENIJE_OFFICES_MAX_BYTES } from './offices.js';
import { isNotFoundReply, normalizePostaSlovenijeNumber, POSTA_SLOVENIJE_MAX_BYTES, PROVIDER, readPostaSlovenije, type PostaSlovenijeReading } from './parser.js';

// The guest lookup of Pošta Slovenije's MojaPošta app and web tracker. The
// web tracker sends an invisible reCAPTCHA token with it; the app sends none,
// and the service answers a client that names itself as the app.
export const POSTA_SLOVENIJE_ENDPOINT = 'https://moja.posta.si/api/v1/parcels/track/';
// The app's own User-Agent, "MojaPosta/<version> (<platform>)". The service
// refuses other clients without a reCAPTCHA token.
export const POSTA_SLOVENIJE_USER_AGENT = 'MojaPosta/2.5.0 (android)';
// The service's own JSON refusals: an unknown number, and a client it does not let in.
const ANSWERS = [403, 404];
// An edge or firewall page, which can come back with HTTP 200.
const BLOCKED = /<title>\s*(?:Just a moment|Access Denied|Attention Required|403 Forbidden)|_cf_chl_opt|cf-turnstile|Azure Front Door|Request blocked/i;

const BUDGET_MS = 15_000;

export class PostaSlovenijeTracker {
  private readonly offices = new PointDirectory(async ({ signal, timeoutMs }, office): Promise<PickupHours | null> => {
    const { bytes } = await fetchBounded(`${POSTA_SLOVENIJE_OFFICES}${office}`, { signal,
      headers: { Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent) } },
    { provider: PROVIDER, timeoutMs, maxBytes: POSTA_SLOVENIJE_OFFICES_MAX_BYTES, fetcher: this.options.fetcher });
    return officeHours(parseJsonBytes(bytes, PROVIDER), office);
  });

  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The parcel, with the hours of the post office it waits at, which its scan only names. */
  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const budgetMs = context.budgetMs ?? BUDGET_MS;
    const startedAt = performance.now();
    const { result, office } = await this.read(raw, { ...context, budgetMs });
    if (!office) return result;
    let hours: PickupHours | null | undefined;
    const placed = await withPointAddress(result, { leftMs: budgetMs - (performance.now() - startedAt), signal: context.signal }, async (point, request) => {
      hours = await this.offices.read(request, office);
      return point;
    });
    return hours ? { ...placed, pickup_hours: hours } : placed;
  }

  /** The parcel's own answer, without the post office finder. */
  async history(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    return (await this.read(raw, context)).result;
  }

  private async read(raw: string, context: TrackingContext): Promise<PostaSlovenijeReading> {
    const number = normalizePostaSlovenijeNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<PostaSlovenijeReading> => {
      // No Content-Type: on a GET the service reads it as an empty JSON body and answers 400.
      const { response, bytes } = await fetchBounded(`${POSTA_SLOVENIJE_ENDPOINT}?TrackingNumber=${encodeURIComponent(number)}`, {
        signal, headers: { Accept: 'application/json', 'User-Agent': POSTA_SLOVENIJE_USER_AGENT },
      }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: POSTA_SLOVENIJE_MAX_BYTES,
        allowHttpStatuses: ANSWERS, fetcher: this.options.fetcher });
      let payload: unknown;
      try { payload = parseJsonBytes(bytes, PROVIDER); }
      catch (cause) {
        if (response.status === 403 || BLOCKED.test(decodeText(bytes.subarray(0, 64_000)))) {
          throw new ChallengeError(PROVIDER, 'Pošta Slovenije answered with a block page', { cause });
        }
        if (response.status === 404) throw new TransportError(PROVIDER, 'Pošta Slovenije tracking service is unavailable', { cause });
        throw new SchemaError(PROVIDER, 'Pošta Slovenije returned invalid tracking JSON', { cause });
      }
      if (response.status === 404) {
        // Only the service's own notice for this number is a missing parcel; a missing route is not.
        if (isNotFoundReply(payload, number)) throw new NotFoundError(PROVIDER);
        throw new TransportError(PROVIDER, 'Pošta Slovenije tracking service is unavailable');
      }
      if (response.status === 403) throw new ChallengeError(PROVIDER, 'Pošta Slovenije refused the app\'s guest lookup');
      return readPostaSlovenije(payload, number);
    };
    // A request that fails to reach Pošta Slovenije, or hangs, gets one more
    // try: the first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'posta-slovenije', budgetMs: context.budgetMs ?? BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PostaSlovenijeTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'posta-slovenije', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.history(number, context),
      () => accepted(() => normalizePostaSlovenijeNumber(number))),
  };
};
