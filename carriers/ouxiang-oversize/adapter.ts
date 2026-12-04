import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { CARRIER, normalizeOuxiangNumber, OUXIANG_MAX_BYTES, parseOuxiang, PROVIDER } from './parser.js';

export { normalizeOuxiangNumber, parseOuxiang } from './parser.js';

/** The lookup the guest tracking view of the firm's TMS asks. */
export const OUXIANG_LOOKUP = 'https://sys.chaodajian.com/cloud/app/tms/transit/api/WebsiteApi?op=Track';
const PAGE = 'https://sys.chaodajian.com/index.html';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha|滑块|验证码/i;
const DEFAULT_BUDGET_MS = 20_000;

/** The view's form body for one number: the numbers joined and ended by commas, and the client it names. */
export const ouxiangLookupBody = (number: string): string => new URLSearchParams({ key_word: `${number},`, _os: 'web' }).toString();

export class OuxiangTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    // The view sends an empty token header when no one is signed in.
    const { response, bytes } = await fetchBounded(OUXIANG_LOOKUP, {
      method: 'POST', signal, body: ouxiangLookupBody(number),
      headers: { Accept: 'application/json, text/javascript, */*', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        token: '', Origin: 'https://sys.chaodajian.com', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider: CARRIER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: OUXIANG_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [301, 302, 303, 307, 308, 403, 404, 405] });
    const body = decodeText(bytes, 'utf-8');
    if (CHALLENGE.test(body.slice(0, 64_000)) && !body.trimStart().startsWith('{')) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    // A redirect or a missing route is a moved lookup, not a missing waybill.
    if (response.status !== 200) throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
    let payload: unknown;
    try {
      payload = JSON.parse(body.replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`, { cause: error });
    }
    return parseOuxiang(payload, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeOuxiangNumber(raw);
    // A read that fails to reach the lookup, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new OuxiangTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
