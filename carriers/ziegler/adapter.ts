import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { normalizeZieglerNumber, parseZieglerReply, PROVIDER, ZIEGLER_MAX_BYTES } from './parser.js';

/** Ziegler's Easytrack, over HTTPS. */
const ORIGIN = 'https://www.tzg-infocenter.com';
export const DETAILS = `${ORIGIN}/easytrack/sending-details.php`;
export const LOOKUP = `${ORIGIN}/easytrack/lib-php/get-details-envoi.php`;

/**
 * The day's key the tracking page sends with a number: the SHA-256, in hex, of the date as yyyymmdd.
 * The page takes it from the browser's date and the details page refuses another day's: the date in Paris.
 */
export async function easytrackKey(now: Date = new Date()): Promise<string> {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = (type: string) => parts.find((candidate) => candidate.type === type)?.value ?? '';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${part('year')}${part('month')}${part('day')}`));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The number with the day's key, in English and without the recipient's postcode, as the details page posts it. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const key = await easytrackKey();
    const { response, bytes } = await fetchBounded(LOOKUP, {
      method: 'POST',
      signal,
      headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest', Origin: ORIGIN, Referer: `${DETAILS}?ku=${encodeURIComponent(number)}&cd=${key}`,
        'User-Agent': userAgentOf(this.options.userAgent) },
      body: new URLSearchParams({ 'easy-ku': number, 'easy-cd': key, 'easy-lg': 'en', 'easy-mzc': '' }).toString(),
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: ZIEGLER_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    const body = decodeText(bytes, 'utf-8');
    // Imperva fronts Easytrack: a refusal with its page is a browser check, not a missing shipment.
    if (response.status === 403 && /_Incapsula_Resource|Incapsula incident/i.test(body)) {
      throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { status: 403 });
    }
    // The route answers every number; a redirect, a refusal or a missing route is a moved service, not a missing shipment.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return parseZieglerReply(body, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeZieglerNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'ziegler', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'ziegler', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeZieglerNumber(number))),
  };
};
