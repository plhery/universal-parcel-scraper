import type { AdapterEnvironment } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, RateLimitedError, SchemaError, TransportError, UpstreamHttpError, UpstreamNetworkError } from '../../core/errors/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { TRAWL_TRANSPORT_ALLOWANCE_MS } from '../../core/transport/trawl.js';

export const BROWSER_TIMEOUT_MS = 40_000;
const MAX_BYTES = 1_000_000;

/** An airline's tracker behind Akamai: its page of one waybill, and the request the browser service sends from there. */
export interface GuardedTracker {
  provider: string;
  name: string;
  url: string;
  endpoint: string;
  waybill: string;
}

/** The tracker's answer for the whole waybill: its status, and the JSON it holds, if read. */
export interface GuardedReply {
  status: number;
  data(): unknown;
  /** The error of a status that says nothing about the waybill. */
  failure(): Error;
}

/**
 * Akamai resets such a tracker's request from any client it has not seen move about the page, so the browser
 * service asks from the page and hands back only the reply for the whole waybill.
 */
export async function guardedReply<T>(environment: AdapterEnvironment, tracker: GuardedTracker, signal: AbortSignal, remainingMs: number,
  read: (reply: GuardedReply) => T): Promise<T> {
  const { provider, name, url, endpoint, waybill } = tracker, { trawl } = environment;
  if (!trawl) throw new ChallengeError(provider, `${name} needs the browser tracking service`);
  const allowance = Math.min(TRAWL_TRANSPORT_ALLOWANCE_MS, Math.max(1000, Math.floor(remainingMs / 10)));
  const timeoutMs = Math.floor(Math.min(BROWSER_TIMEOUT_MS, remainingMs - allowance));
  if (timeoutMs < 5000) throw new BudgetExceededError(provider, remainingMs);
  const failure = (status: number, retryAfter?: number): Error => {
    if ([401, 403, 428].includes(status)) return new ChallengeError(provider, `${name} refused the tracking request`, { status });
    return status === 429 ? new RateLimitedError(provider, retryAfter) : new UpstreamHttpError(provider, status, retryAfter);
  };
  try {
    const page = await trawl.scrape({ url, skipHttp: true, maxTier: 3, maxTimeout: timeoutMs, captureResponses: [endpoint], settleTimeout: timeoutMs },
      { provider, timeoutMs, signal, fetcher: environment.fetcher, maxBytes: 4 * MAX_BYTES, requireSolved: false, captureWindow: 'last' });
    signal.throwIfAborted();
    if (page.url !== url) throw new SchemaError(provider, `${name} left its tracking page`);
    const replies = page.capturedResponses.filter((reply) => reply.url === endpoint), reply = replies[0];
    if (replies.length > 1 || (reply && reply.trackingNumberSubmitted !== waybill)) throw new SchemaError(provider, `${name} did not bind the whole tracking request`);
    if (!reply) {
      if (page.statusCode >= 400) throw failure(page.statusCode);
      throw new ChallengeError(provider, `${name}'s firewall did not accept the browser`, { reason: 'verification_unfinished' });
    }
    return read({
      status: reply.status,
      failure: () => failure(reply.status, retryAfterMs(Object.entries(reply.headers).find(([key]) => key.toLowerCase() === 'retry-after')?.[1])),
      data: () => {
        if (reply.error || reply.truncated || reply.base64Encoded || typeof reply.body !== 'string'
          || new TextEncoder().encode(reply.body).byteLength > MAX_BYTES) throw new TransportError(provider, `${name} returned incomplete tracking data`);
        try { return JSON.parse(reply.body) as unknown; } catch { throw new SchemaError(provider, `${name} returned invalid tracking JSON`); }
      },
    });
  } catch (error) {
    // The outer browser-service request contains the waybill.
    if (error instanceof UpstreamHttpError) throw new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
    if (error instanceof UpstreamNetworkError) throw new UpstreamNetworkError(error.provider, error.cause);
    throw error;
  }
}
