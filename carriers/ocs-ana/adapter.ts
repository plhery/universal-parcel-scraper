import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { carrierErrorKind, ChallengeError, NotFoundError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { trustingIntermediates } from '../../core/transport/intermediates.js';
import { GEOTRUST_G2_TLS_CN_RSA4096_CA1 } from './certificate.js';
import { OCS_CHINA_LOOKUP, OCS_CHINA_MAX_BYTES, OCS_CHINA_PAGE, OCS_CHINA_PROVIDER, parseOcsChina } from './china.js';
import {
  CARRIER, normalizeOcsNumber, OCS_HISTORY, OCS_LOOKUP, OCS_LOOKUP_MAX_BYTES, OCS_MAX_BYTES, ocsRoute, parseOcs, PROVIDER, type OcsHandoff,
} from './parser.js';

const REDIRECTS = [301, 302, 303, 307, 308];
const DEFAULT_BUDGET_MS = 20_000;
// The lookup's reply is one line. It only names the delivery company, so it never holds up the history for long.
const LOOKUP_MS = 3_000;
// OCS China's server sends its certificate without the intermediate, which Node does not fetch itself.
const trustingChina = trustingIntermediates([GEOTRUST_G2_TLS_CN_RSA4096_CA1]);

/** The lookup's address for one waybill, as the tracking form on OCS's site opened it. */
export function ocsLookupUrl(number: string): string {
  return `${OCS_LOOKUP}?cwbno=${encodeURIComponent(number)}`;
}

/** The history page's address for one waybill, where the lookup sends it. */
export function ocsHistoryUrl(number: string): string {
  return `${OCS_HISTORY}?cwbno=${encodeURIComponent(number)}`;
}

/** Japan's page does not hold the waybill, or failed to answer: not reached, hung or refused. */
function asksChina(error: unknown): boolean {
  const kind = carrierErrorKind(error);
  return kind === 'not_found' || kind === 'transport' || kind === 'challenge';
}

export class OcsTracker {
  readonly #china: typeof fetch;

  /** OCS China is read trusting the intermediate its certificate needs, over the global fetch or a host's own fetcher. */
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    this.#china = trustingChina(options.fetcher);
  }

  /** One page. Both answer HTTP 200, a waybill they do not hold included: another status is a moved route or a refusal. */
  private async page(url: string, signal: AbortSignal, timeoutMs: number, maxBytes: number): Promise<string> {
    const { response, bytes } = await fetchBounded(url, { signal, headers: {
      // The history page answers in the language asked, Japanese otherwise.
      Accept: 'text/html', 'Accept-Language': 'en', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 403, 404, 410] });
    if (response.status === 403) throw new ChallengeError(PROVIDER, 'OCS refused the lookup', { status: 403 });
    if (response.status !== 200) throw new TransportError(PROVIDER, 'OCS tracking page is unavailable', { status: response.status });
    return decodeText(bytes);
  }

  /** The delivery company the lookup hands the waybill to. A lookup that fails or does not answer in time names none. */
  private async handoff(number: string, signal: AbortSignal, timeoutMs: number): Promise<OcsHandoff> {
    try {
      return ocsRoute(await this.page(ocsLookupUrl(number), signal, timeoutMs, OCS_LOOKUP_MAX_BYTES), number);
    } catch {
      return {};
    }
  }

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    // OCS's page holds the history, a delivery company's scans included; the lookup, asked at the same time, only names
    // the company. OCS took its tracking form off the lookup after a vulnerability notice, and its host stopped answering.
    const lookup = new AbortController();
    const handoff = this.handoff(number, AbortSignal.any([signal, lookup.signal]), Math.min(LOOKUP_MS, timeoutMs));
    try {
      const html = await this.page(ocsHistoryUrl(number), signal, timeoutMs, OCS_MAX_BYTES);
      const named = await handoff;
      signal.throwIfAborted();
      return parseOcs(html, number, named);
    } finally {
      lookup.abort();
    }
  }

  /**
   * OCS China's lookup for one waybill, which holds a waybill shipped from China from the shipper's data entry.
   * It answers HTTP 200, a waybill it does not hold included.
   */
  async china(raw: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const number = normalizeOcsNumber(raw);
    // The form post the tracking page's script sends. Its slider check runs in the page alone.
    const { response, bytes } = await fetchBounded(OCS_CHINA_LOOKUP, { method: 'POST', signal, headers: {
      Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest', Referer: OCS_CHINA_PAGE, 'User-Agent': userAgentOf(this.options.userAgent),
    }, body: new URLSearchParams({ 'numbers[]': number }).toString() }, { provider: OCS_CHINA_PROVIDER,
      timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: OCS_CHINA_MAX_BYTES, redirect: 'manual', fetcher: this.#china,
      allowHttpStatuses: [...REDIRECTS, 403, 404, 410] });
    if (response.status === 403) throw new ChallengeError(OCS_CHINA_PROVIDER, 'OCS China refused the lookup', { status: 403 });
    if (response.status !== 200) throw new TransportError(OCS_CHINA_PROVIDER, 'OCS China lookup is unavailable', { status: response.status });
    return parseOcsChina(decodeText(bytes), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeOcsNumber(raw);
    // A read that fails to reach OCS, or hangs, is sent once more: the first try gets half of the budget, the retry
    // half of the rest. A waybill Japan's page does not hold, or fails to answer for, goes to OCS China with what is left.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs))),
      { id: 'china', recovers: asksChina, run: async ({ signal, remainingMs, previousError }) => {
        try {
          return await this.china(number, signal, remainingMs);
        } catch (error) {
          // OCS China only adds a waybill it holds: its not holding one leaves Japan's failure as it was, and its failing
          // leaves Japan's not-found, so an outage or a changed certificate in China never turns unknown waybills into failures.
          if (error instanceof NotFoundError || carrierErrorKind(previousError) === 'not_found') throw previousError;
          throw error;
        }
      } },
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new OcsTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry', 'china'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeOcsNumber(number))),
  };
};
