import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import {
  formFields, normalizeSuperParcelNumber, parseSuperParcelTracking, PROVIDER, readSuperParcelConfig, readSuperParcelQuery,
  SUPER_PARCEL_MAX_BYTES,
} from './parser.js';

/** Super Parcel Track's tracker, over HTTPS. */
export const ORIGIN = 'https://track-sp.com';
export const DETAIL = `${ORIGIN}/tracking/detail`;
export const CONFIG = `${ORIGIN}/tracking/detail/from_us_site_need_config.html`;
export const HISTORY = `${ORIGIN}/tracking/detail/ajaxTracking.html`;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf/i;

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async get(url: string, signal: AbortSignal, deadline: number, init: RequestInit): Promise<string> {
    const { response, bytes } = await fetchBounded(url, { ...init, signal }, { provider: PROVIDER,
      timeoutMs: Math.max(1, Math.floor(deadline - Date.now())), maxBytes: SUPER_PARCEL_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [301, 302, 303, 307, 308] });
    // The routes answer every number; a redirect or a missing route is a moved service, not a missing parcel.
    if (!response.ok) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`);
    return decodeText(bytes);
  }

  private async post(url: string, form: URLSearchParams, referer: string, signal: AbortSignal, deadline: number): Promise<unknown> {
    const body = await this.get(url, signal, deadline, { method: 'POST', body: form.toString(), headers: {
      Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest', Referer: referer, Origin: ORIGIN, 'User-Agent': userAgentOf(this.options.userAgent),
    } });
    try {
      return JSON.parse(body);
    } catch (cause) {
      if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { cause });
      throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
    }
  }

  /** The detail page's query, its config lookup and the history lookup, within one budget. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = Date.now() + timeoutMs;
    const page = `${DETAIL}?tracking_num=${encodeURIComponent(number)}`;
    const html = await this.get(page, signal, deadline, { method: 'GET', headers: {
      Accept: 'text/html,application/xhtml+xml', 'User-Agent': userAgentOf(this.options.userAgent),
    } });
    const query = readSuperParcelQuery(html, number);
    const config = readSuperParcelConfig(await this.post(CONFIG, formFields('requestData', query), page, signal, deadline), number);
    return parseSuperParcelTracking(await this.post(HISTORY, formFields('config', config), page, signal, deadline), number, config);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSuperParcelNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'super-parcel-track', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'super-parcel-track', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeSuperParcelNumber(number))),
  };
};
