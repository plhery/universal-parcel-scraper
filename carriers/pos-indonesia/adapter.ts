import { recognizeFromBrowserLookup, type AdapterEnvironment, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS } from '../../core/transport/trawl.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { isRecord } from '../../core/types.js';
import { normalizePosIndonesiaNumber, parsePosIndonesia, POS_INDONESIA_MAX_BYTES, PROVIDER } from './parser.js';

/**
 * The English tracking page, which reads the number from its address. It runs a Cloudflare Turnstile
 * check, then posts the number with the check's token to a server action at its own address.
 */
export const posIndonesiaPageUrl = (number: string): string => `https://www.posindonesia.co.id/en/tracking/${number}`;

export class PosIndonesiaTracker {
  constructor(private readonly environment: AdapterEnvironment) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizePosIndonesiaNumber(raw);
    return runSteps({ carrier: 'pos-indonesia', recorder: this.environment.recorder, signal: context.signal,
      budgetMs: context.budgetMs ?? 60_000 + TRAWL_TRANSPORT_ALLOWANCE_MS }, [
      { id: 'trawl', run: ({ signal, remainingMs }) => this.browser(number, signal, remainingMs) },
    ]);
  }

  // The action needs the page's Turnstile token, so the page loads in the browser service, runs its check and posts
  // the number itself, and the service hands back only that number's answer.
  private async browser(number: string, signal: AbortSignal, remainingMs: number): Promise<CarrierResult> {
    const trawl = this.environment.trawl;
    if (!trawl) throw new ChallengeError(PROVIDER, 'Pos Indonesia needs the browser tracking service');
    const url = posIndonesiaPageUrl(number);
    const allowance = Math.min(TRAWL_TRANSPORT_ALLOWANCE_MS, Math.max(1000, Math.floor(remainingMs / 10)));
    const timeoutMs = Math.floor(Math.min(45_000, remainingMs - allowance));
    if (timeoutMs < 8000) throw new BudgetExceededError(PROVIDER, remainingMs);
    try {
      const page = await trawl.scrape({ url, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs,
        captureResponses: [url], settleTimeout: timeoutMs }, { provider: PROVIDER, timeoutMs, signal,
        fetcher: this.environment.fetcher, maxBytes: 4 * POS_INDONESIA_MAX_BYTES, requireSolved: false, captureWindow: 'last' });
      signal.throwIfAborted();
      if (page.url !== url) throw new SchemaError(PROVIDER, 'Pos Indonesia left its tracking page');
      const replies = page.capturedResponses.filter(row => row.url === url);
      if (replies.length > 2) throw new SchemaError(PROVIDER, 'Pos Indonesia returned too many tracking replies');
      if (replies.some(row => row.trackingNumberSubmitted !== number)) throw new SchemaError(PROVIDER, 'Pos Indonesia did not bind the whole tracking request');
      const row = replies.at(-1);
      if (row) {
        if ([401, 403, 428, 503].includes(row.status) || row.error === 'challenge-html') {
          throw new ChallengeError(PROVIDER, 'Pos Indonesia refused guest verification', { status: row.status });
        }
        const retryAfter = retryAfterMs(Object.entries(row.headers).find(([k]) => k.toLowerCase() === 'retry-after')?.[1]);
        if (row.status === 429) throw new RateLimitedError(PROVIDER, retryAfter);
        if (row.status !== 200) throw new UpstreamHttpError(PROVIDER, row.status, retryAfter);
        if (row.error === 'invalid-reply') throw new SchemaError(PROVIDER, 'Pos Indonesia returned an unreadable tracking reply');
        if (row.error || row.truncated || row.base64Encoded || typeof row.body !== 'string'
          || new TextEncoder().encode(row.body).byteLength > POS_INDONESIA_MAX_BYTES) throw new TransportError(PROVIDER, 'Pos Indonesia returned incomplete tracking data');
        let data: unknown; try { data = JSON.parse(row.body); } catch { throw new SchemaError(PROVIDER, 'Pos Indonesia returned an unreadable tracking reply'); }
        return parsePosIndonesia(data, number);
      }
      // A page that never loaded, or a check that never let the page post the number.
      if ([401, 403, 428, 503].includes(page.statusCode)) throw new ChallengeError(PROVIDER, 'Pos Indonesia refused its tracking page', { status: page.statusCode });
      if (page.statusCode === 429) throw new RateLimitedError(PROVIDER);
      if (page.statusCode >= 400) throw new UpstreamHttpError(PROVIDER, page.statusCode);
      const timing: unknown = Array.isArray(page.raw.timings) ? page.raw.timings.at(-1) : undefined;
      const reason = isRecord(timing) && typeof timing.reason === 'string' ? timing.reason : '';
      if (reason.startsWith('pos-indonesia-verification')) throw new ChallengeError(PROVIDER, 'Pos Indonesia’s verification did not finish');
      if (reason === 'pos-indonesia-runtime') throw new TransportError(PROVIDER, 'Pos Indonesia could not open its tracking page');
      throw new TransportError(PROVIDER, 'Pos Indonesia did not capture its tracking reply');
    } catch (error) {
      // The outer browser-service request can contain the input or session state.
      if (error instanceof UpstreamHttpError) throw new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
      if (error instanceof UpstreamNetworkError) throw new UpstreamNetworkError(error.provider, error.cause);
      throw error;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PosIndonesiaTracker(environment);
  return {
    id: 'pos-indonesia', recordsSteps: true, steps: ['trawl'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognizeWithBrowser: (number, context) => recognizeFromBrowserLookup(() => tracker.fetch(number, context)),
  };
};
