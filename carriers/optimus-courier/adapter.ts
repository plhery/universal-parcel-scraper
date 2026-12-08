import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeOptimusNumber, OPTIMUS_MAX_BYTES, optimusNonce, optimusScripts, parseOptimusReply, PROVIDER, refusesNonce } from './parser.js';

/** Optimus Courier's tracker, over HTTPS. */
export const ORIGIN = 'https://optimuscourier.ro';
export const PAGE = `${ORIGIN}/tracking/`;
export const LOOKUP = `${ORIGIN}/wp-admin/admin-ajax.php`;
// The page and LiteSpeed's script bundle are a few hundred kilobytes.
const PAGE_MAX_BYTES = 2 * 1024 * 1024;
// The page's scripts tried for the nonce, its LiteSpeed bundle first.
const MAX_SCRIPTS = 3;
const REFUSED = [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503];

class Tracker {
  /** The page's nonce, kept while the tracker takes it. */
  private nonce: string | null = null;

  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async get(url: string, signal: AbortSignal, timeoutMs: number, accept: string): Promise<string> {
    const { response, bytes } = await fetchBounded(url, {
      signal, headers: { Accept: accept, Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: PAGE_MAX_BYTES, timeoutMs, redirect: 'manual', allowHttpStatuses: REFUSED });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking page is unavailable`, { status: response.status });
    return decodeText(bytes, 'utf-8');
  }

  /** The nonce the tracking page gives every visitor, printed into the page or, with LiteSpeed, its script bundle. */
  private async freshNonce(url: string, signal: AbortSignal, timeoutMs: number): Promise<string> {
    const page = await this.get(url, signal, timeoutMs, 'text/html,application/xhtml+xml');
    let nonce = optimusNonce(page);
    for (const script of optimusScripts(page, ORIGIN).slice(0, MAX_SCRIPTS)) {
      if (nonce) break;
      nonce = optimusNonce(await this.get(script, signal, timeoutMs, '*/*'));
    }
    if (!nonce) throw new SchemaError(PROVIDER, `${PROVIDER} tracking page has no nonce`);
    this.nonce = nonce;
    return nonce;
  }

  private async post(number: string, nonce: string, signal: AbortSignal, timeoutMs: number): Promise<string> {
    const body = new FormData();
    body.append('action', 'awb_track');
    body.append('nonce', nonce);
    body.append('awb_nr', number);
    const { response, bytes } = await fetchBounded(LOOKUP, {
      method: 'POST', signal, body,
      headers: { Accept: 'application/json, */*', Origin: ORIGIN, Referer: `${PAGE}?awb_nr=${encodeURIComponent(number)}`,
        'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: OPTIMUS_MAX_BYTES, timeoutMs, redirect: 'manual', allowHttpStatuses: REFUSED });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    // The action answers every AWB with HTTP 200; a redirect, a refusal or a missing route is a moved service.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return decodeText(bytes, 'utf-8');
  }

  /**
   * The AWB posted as the tracking page posts it, with a fresh page's nonce when the kept one is refused. LiteSpeed
   * keeps the page and its bundle for a week and WordPress a nonce for a day, so the cache can hand out a nonce the
   * tracker refuses: the page is then asked by the AWB's own link, with jQuery's stamp so that it is rendered anew.
   */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    let body = this.nonce ? await this.post(number, this.nonce, signal, timeoutMs) : null;
    for (const page of [PAGE, `${PAGE}?awb_nr=${encodeURIComponent(number)}&_=${Date.now()}`]) {
      if (body !== null && !refusesNonce(body)) break;
      this.nonce = null;
      body = await this.post(number, await this.freshNonce(page, signal, timeoutMs), signal, timeoutMs);
    }
    return parseOptimusReply(body!, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeOptimusNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'optimus-courier', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'optimus-courier', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeOptimusNumber(number))),
  };
};
