/**
 * DPS (达派思)'s order search on worlddps.com, `/order-serch`, posts `{odds: [number]}` to
 * `/prod-api/client/logistics/noToken/getLogistics`, which answers `{code, msg, data}` with `data` the orders found.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { CARRIER, DPS_MAX_BYTES, normalizeDpsNumber, parseDps, PROVIDER } from './parser.js';

export { normalizeDpsNumber, parseDps } from './parser.js';

export const DPS_PAGE = 'https://www.worlddps.com/order-serch';
export const DPS_LOOKUP = 'https://www.worlddps.com/prod-api/client/logistics/noToken/getLogistics';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const ALLOWED = [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 500, 502, 503];
const DEFAULT_BUDGET_MS = 15_000;

/** The reply's `data`, once the envelope says the lookup ran; a page in its place is a check or a moved route. */
export function dpsData(status: number, body: string): unknown {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
  if (status !== 200) throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status });
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch (error) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not JSON`, { cause: error });
  }
  // RuoYi's envelope: code 200 and the orders, or another code with a message and no data.
  if (!isRecord(payload) || payload.code !== 200) throw new SchemaError(CARRIER, `${PROVIDER} refused the lookup`);
  return payload.data;
}

export class DpsTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { response, bytes } = await fetchBounded(DPS_LOOKUP, {
      method: 'POST', signal, body: JSON.stringify({ odds: [number] }), headers: {
        Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json;charset=utf-8',
        Origin: 'https://www.worlddps.com', Referer: DPS_PAGE, 'User-Agent': userAgentOf(this.options.userAgent),
      },
    }, { provider: CARRIER, fetcher: this.options.fetcher, maxBytes: DPS_MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
      redirect: 'manual', allowHttpStatuses: ALLOWED });
    return parseDps(dpsData(response.status, decodeText(bytes, 'utf-8').replace(/^\uFEFF/, '').trim()), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeDpsNumber(raw);
    // A request that fails to reach the site, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new DpsTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeDpsNumber(number))),
  };
};
