import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { shipbobRequestNumber } from './number.js';
import { parseShipbob, parseShipbobShop, PROVIDER, refusesFormat } from './parser.js';

/** The service behind ShipBob's tracking page, which answers a parcel's number alone. */
export const SHIPBOB_API = 'https://api.shipbob.com/tracking/api/v1/tracking/';
const MAX_BYTES = 1024 * 1024;
const SHOP_MAX_BYTES = 64 * 1024;
const SHOP_TIMEOUT_MS = 3_000;
const DEFAULT_BUDGET_MS = 20_000;
/** A browser check served in place of the JSON, whatever its HTTP status. */
const BLOCKED = /_cf_chl_opt|cf-turnstile|challenge-platform|g-recaptcha|h-captcha|<title>\s*(?:Just a moment|Attention Required|Access Denied)/i;

interface Read { signal: AbortSignal; timeoutMs: number; maxBytes: number; allow?: readonly number[] }

export class ShipbobTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private ask(route: string, { signal, timeoutMs, maxBytes, allow = [] }: Read) {
    return fetchBounded(`${SHIPBOB_API}${route}`, { signal, headers: {
      Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: allow });
  }

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await this.ask(number, { signal, timeoutMs, maxBytes: MAX_BYTES, allow: [400, 403] });
    if (response.status === 403) throw new ChallengeError(PROVIDER, 'ShipBob refused the lookup', { status: 403 });
    // A number of ShipBob's form that it does not hold: a success without a body.
    if (response.status === 204) throw new NotFoundError(PROVIDER);
    if (BLOCKED.test(decodeText(bytes.subarray(0, 64_000)))) throw new ChallengeError(PROVIDER, 'ShipBob answered with a browser check');
    const payload = parseJsonBytes(bytes, PROVIDER);
    if (response.status === 400) {
      if (refusesFormat(payload)) throw new InvalidInputError(PROVIDER, 'ShipBob refused the number’s format');
      throw new SchemaError(PROVIDER, 'ShipBob refused the request', { status: 400 });
    }
    return parseShipbob(payload, number);
  }

  /** The shop's name, which the page shows over the parcel of a shop that set it. The parcel's scans do not depend on it. */
  private async shop(number: string, signal: AbortSignal, timeoutMs: number): Promise<string> {
    try {
      const { response, bytes } = await this.ask(`${number}/brand-assets`, { signal, timeoutMs, maxBytes: SHOP_MAX_BYTES });
      return response.status === 204 ? '' : parseShipbobShop(parseJsonBytes(bytes, PROVIDER));
    } catch {
      signal.throwIfAborted();
      return '';
    }
  }

  private async withShop(result: CarrierResult, number: string, signal: AbortSignal, remainingMs: number): Promise<CarrierResult> {
    const shop = remainingMs < 1 ? '' : await this.shop(number, signal, Math.min(SHOP_TIMEOUT_MS, remainingMs));
    return shop ? { ...result, sender_name: shop } : result;
  }

  async fetch(raw: string, context: TrackingContext = {}, { shop = true }: { shop?: boolean } = {}): Promise<CarrierResult> {
    const number = shipbobRequestNumber(raw);
    const lookup = async (signal: AbortSignal, remainingMs: number, timeoutMs: number): Promise<CarrierResult> => {
      const started = Date.now();
      const result = await this.read(number, signal, timeoutMs);
      return shop ? this.withShop(result, number, signal, remainingMs - (Date.now() - started)) : result;
    };
    // A read that fails to reach ShipBob, or hangs, gets one more: the first gets half of the budget.
    return runSteps({ carrier: 'shipbob', budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => lookup(signal, remainingMs, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => lookup(signal, remainingMs, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ShipbobTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'shipbob', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context, { shop: false }),
      () => accepted(() => shipbobRequestNumber(number))),
  };
};
