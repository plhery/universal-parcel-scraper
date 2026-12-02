import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, NotFoundError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { BIG_SMART_MAX_BYTES, normalizeBigSmartNumber, parseBigSmartReply, PROVIDER } from './parser.js';

export const PAGE = 'https://bigsmart.mx/en/tracking/';
export const API = 'https://api.bigsmart.mx/api/order-logs/';
const ORIGIN = 'https://bigsmart.mx';
// The visitor bearer the tracker's script gives every visitor, XOR-masked there; no account or cookie.
export const VISITOR_TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.eyJhdWQiOiIxIiwianRpIjoiMDg3YTNmOTE5ZjNhOTNmNWYyNGZiM2M2Y2E1MjQxNjQ1ZWNjZThiYjBjYjQ4NzQ2MzYyZTg2ODAyMjNkYjliZmU3MDFlODUwYWQ3ZDgxYTIiLCJpYXQiOjE3ODczMjkxOTEuNjc5NzEzLCJuYmYiOjE3ODczMjkxOTEuNjc5NzE2LCJleHAiOjE4MTg4NjUxOTEuNjc0MDQ5LCJzdWIiOiIxOSIsInNjb3BlcyI6W119.oJU3gkaOhGQcpARbCr6vZQ60hOYqMG9UWuHLclI_nlQogezj-Pd4uruY9wVnZ9KNeguf0fxkG62vs_2DTdWp1mFNG7OGk7b2-LavDn9T11z5aj9LZ19dfw1Mm8AV9LW69exqzhsLgOYAOGHuTQm7rVXAKHoFvyyV3mb-TwkEujAl2sUuUpjTMul2ksqGJbo1k--QPodpii0F7XeMz42eJ15RghGmEETfjaN5VcO6aiBNBmVv7cKusHjfxnP4NSZszToDjp6t1SV4LBw34VOLQzpUKfvVrwuKQF_N6n4gIhkYelcp5Kf7mXXFrBATj0npg437kWUB6sepVNpF_1F9fLGJwANf8Objk1TCKbV6cfzguWN97Z5qgtbXySiK2SSgo9ur4u5wGfkWBFBFrj_Pa3ZkmzvWFB-VViW2pLMzb9gWea44AaStPfaatNCgwWegkNkCtvFyifCR1bsYVDy7EFInYuehT5RudhybKwOxHoR54Q3p3bYNKYOh7SaTvxxe8_UkiFizow-wFJprPAHK3L0DjhTMvN3_vaGOIsD083KVDs7qmmwEC3LkewUtEOm_SVf1YN_MgX3EiEeF5oG7BmIsoSypNt0x3plfVxUA_SBHJ3hzIEYP0Tb1yighSVaTziZI6vvcNprCyKH-iMMMssaPF-zrIitChlMiExT745A'; // gitleaks:allow
// The message of the tracker's 404 for a number it does not hold.
const MISSING = /^No se encontr|not found/i;
const SCRIPT = /\/js\/p-[0-9a-f]+\.js/;
const SCRIPT_MAX_BYTES = 2 * 1024 * 1024;

/** The visitor bearer in a tracker script: its base64 parts XORed with its key. */
export function scriptToken(script: string): string | null {
  const key = /tokenKey:\[([\d,\s]+)\]/.exec(script)?.[1]?.split(',').map(Number);
  const parts = /tokenParts:\[((?:"[A-Za-z0-9+/=]*",?)+)\]/.exec(script)?.[1]?.match(/[A-Za-z0-9+/=]+/g);
  if (!key?.length || key.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255) || !parts?.length) return null;
  let bytes: string;
  try {
    bytes = atob(parts.join(''));
  } catch {
    return null;
  }
  let token = '';
  for (let index = 0; index < bytes.length; index++) token += String.fromCharCode(bytes.charCodeAt(index) ^ key[index % key.length]!);
  return /^[\w-]+\.[\w-]+\.[\w-]+$/.test(token) ? token : null;
}

/** The message of a JSON error reply, or nothing. */
function errorMessage(body: string): string {
  try {
    const payload: unknown = JSON.parse(body);
    return typeof payload === 'object' && payload !== null && typeof (payload as { message?: unknown }).message === 'string'
      ? (payload as { message: string }).message : '';
  } catch {
    return '';
  }
}

class Tracker {
  // A bearer read from the tracker's current script once the one above is refused.
  private token = VISITOR_TOKEN;

  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private get(url: string, signal: AbortSignal, timeoutMs: number, maxBytes: number, headers: Record<string, string>) {
    return fetchBounded(url, { signal, headers: { ...headers, 'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes, timeoutMs, redirect: 'manual',
        allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
  }

  /** The tracker page's current bearer, from the script the page loads. */
  private async refreshToken(signal: AbortSignal, timeoutMs: number): Promise<boolean> {
    const page = await this.get(PAGE, signal, timeoutMs, 512 * 1024, { Accept: 'text/html' });
    const path = page.response.status === 200 ? SCRIPT.exec(decodeText(page.bytes, 'utf-8'))?.[0] : undefined;
    if (!path) return false;
    const script = await this.get(`${ORIGIN}${path}`, signal, timeoutMs, SCRIPT_MAX_BYTES, { Accept: '*/*', Referer: PAGE });
    const token = script.response.status === 200 ? scriptToken(decodeText(script.bytes, 'utf-8')) : null;
    if (!token || token === this.token) return false;
    this.token = token;
    return true;
  }

  /** The number asked for as the tracking page asks, with the visitor bearer. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number, refreshed = false): Promise<CarrierResult> {
    const started = Date.now();
    const { response, bytes } = await this.get(`${API}${encodeURIComponent(number)}?populate=true&summary=true&language=en`, signal, timeoutMs,
      BIG_SMART_MAX_BYTES, { Accept: 'application/json', Authorization: `Bearer ${this.token}`, Referer: PAGE });
    const body = decodeText(bytes, 'utf-8');
    if (response.status === 404) {
      if (MISSING.test(errorMessage(body))) throw new NotFoundError(PROVIDER);
      throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: 404 });
    }
    if (response.status === 401 || response.status === 403) {
      // The tracker's bearer has changed: read the current one from its script, once.
      const left = timeoutMs - (Date.now() - started);
      if (!refreshed && left > 1_000 && await this.refreshToken(signal, left / 2)) {
        return this.read(number, signal, timeoutMs - (Date.now() - started), true);
      }
      throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the tracker's visitor bearer`);
    }
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    if (response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: response.status });
    return parseBigSmartReply(body, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeBigSmartNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: 'big-smart', budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'big-smart', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeBigSmartNumber(number))),
  };
};
