import { DateTime } from 'luxon';
import type { AdapterFactory, TrackingContext, TrackingInput } from '../../core/adapter/index.js';
import { ChallengeError, InputRequiredError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { J_AND_T_MIDDLE_EAST_MAX_BYTES } from '../j-and-t-middle-east/parser.js';
import { J_AND_T_EG_ZONE, normalizeJAndTEgNumber, parseJAndTEg, PROVIDER } from './parser.js';

/** The lookup the tracking page on www.jtexpress-eg.com makes for a waybill and the phone digits a visitor types. */
export const J_AND_T_EG_API = 'https://official.jtjms-eg.com/official/logisticsTracking/v2/getDetailByWaybillNo';
const REDIRECTS = [301, 302, 303, 307, 308];
// Bot checks a CDN or firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|AwsWafIntegration|awswaf\.com/i;

/**
 * The phone digits the lookup takes: the last four of the recipient's or sender's phone, as the page's four
 * boxes ask. Without them the tracker shows nothing, so no request is made.
 */
export function jAndTEgPhoneDigits(input: Pick<TrackingInput, 'phoneDigits'>): string {
  const digits = typeof input.phoneDigits === 'string' ? input.phoneDigits.trim() : '';
  if (!/^\d{4}$/.test(digits)) {
    throw new InputRequiredError(PROVIDER, 'phoneDigits',
      'J&T Express Egypt shows a parcel only with the last four digits of the recipient’s or sender’s phone');
  }
  return digits;
}

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    // A JSON lookup answering with a page has been turned away.
    if (CHALLENGE.test(body.slice(0, 64_000)) || /^\s*</.test(body)) {
      throw new ChallengeError(PROVIDER, 'J&T Express Egypt answered with a page instead of its lookup', { cause });
    }
    throw new SchemaError(PROVIDER, 'J&T Express Egypt returned a reply that is not JSON', { cause });
  }
}

export class JAndTEgTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(input: TrackingInput, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeJAndTEgNumber(input.number);
    const digits = jAndTEgPhoneDigits(input);
    // The page names its visitor's offset, which the scan times come in: Egypt's at the time of the lookup.
    const offset = DateTime.fromMillis(Date.now(), { zone: J_AND_T_EG_ZONE }).offset;
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(J_AND_T_EG_API, { method: 'POST', signal, headers: {
        Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json;charset=UTF-8',
        'User-Agent': userAgentOf(this.options.userAgent),
        // The page's headers: its language, its visitor's zone and an empty session token.
        language: 'EN', timezone: `GMT+${offset / 60}`, token: '',
      }, body: JSON.stringify({ waybillNo: [number], langType: 'EN', last4Num: digits }) },
      { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: J_AND_T_MIDDLE_EAST_MAX_BYTES,
        redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 404, 410] });
      if (REDIRECTS.includes(response.status)) throw new TransportError(PROVIDER, 'J&T Express Egypt redirected its tracking lookup');
      // The lookup answers every waybill with HTTP 200; a 404 is a moved route, not an unknown parcel.
      if (response.status === 404 || response.status === 410) throw new TransportError(PROVIDER, 'J&T Express Egypt tracking lookup is unavailable');
      return parseJAndTEg(json(decodeText(bytes)), number, offset);
    };
    // A request that fails to reach the site, or hangs, gets one more try: the
    // first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'j-and-t-eg', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new JAndTEgTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'j-and-t-eg', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input, context),
  };
};
