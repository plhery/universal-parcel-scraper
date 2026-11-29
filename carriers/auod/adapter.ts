import { createHash, randomUUID } from 'node:crypto';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { AUOD_MAX_BYTES, CARRIER, normalizeAuodNumber, notJson, parseAuod, PROVIDER } from './parser.js';

export { auodText, normalizeAuodNumber, parseAuod } from './parser.js';

/** The tracker's API, which the waybill search of https://www.auodexpress.com/user.html calls. */
export const AUOD_API = 'https://sys-new-api.auodexpress.com';
/** The route that gives a visitor's signing token. */
export const AUOD_TOKEN = `${AUOD_API}/api/auth/getToken`;
/** The route the waybill search posts the waybill to. */
export const AUOD_ROUTES = `${AUOD_API}/api/tms/userSys/client/getRouterList`;
const ORIGIN = 'https://www.auodexpress.com';
const REDIRECTS = [301, 302, 303, 307, 308];
// A visitor's token comes back in a few hundred bytes.
const TOKEN_MAX_BYTES = 64 * 1024;
const DEFAULT_BUDGET_MS = 15_000;

/**
 * The page's signature: the upper-case MD5 of the characters of the clock, the nonce, the visitor's id, its token
 * and the JSON body, sorted.
 */
export function auodSignature(timestamp: string, nonce: string, guid: string, signToken: string, body: string): string {
  const sorted = [...`${timestamp}${nonce}${guid}${signToken}${body}`].sort().join('');
  return createHash('md5').update(sorted).digest('hex').toUpperCase();
}

export class AuodTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private headers(): Record<string, string> {
    return { Accept: 'application/json, text/plain, */*', Origin: ORIGIN, Referer: `${ORIGIN}/`, 'User-Agent': userAgentOf(this.options.userAgent) };
  }

  private async json(url: string, init: RequestInit, signal: AbortSignal, maxBytes: number, timeoutMs: number): Promise<unknown> {
    const { response, bytes } = await fetchBounded(url, { ...init, signal }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes,
      timeoutMs: Math.max(1, Math.floor(timeoutMs)), redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 400, 401, 403, 404, 405, 410] });
    // An unknown waybill is HTTP 200 too; anything else is a moved route or a request the API now refuses.
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
    const body = decodeText(bytes).replace(/^\uFEFF/u, '');
    try {
      return JSON.parse(body);
    } catch {
      return notJson(body);
    }
  }

  /** A signing token for a new visitor, as the page asks for one: the visitor's id is `user-` and a random UUID. */
  private async token(guid: string, signal: AbortSignal, timeoutMs: number): Promise<string> {
    const payload = await this.json(`${AUOD_TOKEN}?${new URLSearchParams({ guid })}`, { headers: this.headers() }, signal, TOKEN_MAX_BYTES, timeoutMs);
    if (!isRecord(payload) || typeof payload.result !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid token reply`);
    if (!payload.result) throw new IndeterminateError(PROVIDER, `${PROVIDER} gave no visitor token`);
    const token = isRecord(payload.data) ? payload.data.signToken : undefined;
    if (typeof token !== 'string' || !/^[\w.-]{8,512}$/u.test(token)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid visitor token`);
    return token;
  }

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = Date.now() + timeoutMs;
    // A visitor's id and token of its own for each lookup, with no cookie or account.
    const guid = `user-${randomUUID()}`;
    const signToken = await this.token(guid, signal, timeoutMs / 2);
    const body = JSON.stringify({ wayBillCode: number });
    const timestamp = String(Date.now());
    const nonce = Math.random().toString(36).slice(2);
    // The API answers without the signature as well; the page's signed request keeps a check it starts enforcing
    // from reading as an unknown waybill.
    const payload = await this.json(AUOD_ROUTES, { method: 'POST', body, headers: { ...this.headers(),
      'Content-Type': 'application/json;charset=UTF-8', timestamp, nonce, guid, signature: auodSignature(timestamp, nonce, guid, signToken, body),
    } }, signal, AUOD_MAX_BYTES, deadline - Date.now());
    return parseAuod(payload, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAuodNumber(raw);
    // A request that fails to reach the API, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new AuodTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeAuodNumber(number))),
  };
};
