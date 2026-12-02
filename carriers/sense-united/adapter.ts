/**
 * Sense United's (广州三色联华货运有限公司, 三色联华) tracking form, on www.sense-untied.com, posts the number to the
 * site's WordPress `admin-ajax.php` (action `order_position_find`), which passes on its Hualei (华磊) tenant's track
 * interface, `selectTrack.htm`, unchanged: the same GBK JSON, and the platform's own no-row answer for a number the
 * tenant holds nothing under. The page's script names the site's bare IP, which no longer serves the lookup; the site's
 * own address does. The tenant's host is not shown, so no tracking page settles the no-row answer.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { normalizeHualeiNumber, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';

const CARRIER = 'sense-united';
const PROVIDER = 'Sense United';
export const LOOKUP = 'https://www.sense-untied.com/wp-admin/admin-ajax.php';
const PAGE = 'https://www.sense-untied.com/';
// A record's reply is a few kilobytes.
const MAX_BYTES = 1024 * 1024;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;

/**
 * No Sense United record has been seen, so the tenant names no number shape, partner or wording of its own: the
 * shared rules stage the rows they read. Rows a partner abroad writes can come on its clock, which the record does
 * not name, so every row keeps its wall clock.
 */
export const TENANT: HualeiTenant = { carrier: CARRIER, provider: PROVIDER, origin: PAGE, stage: () => undefined, wallClocks: true };

/** A number the form can be asked for, upper case; anything else is never sent. */
export const normalizeSenseUnitedNumber = (raw: string): string => normalizeHualeiNumber(typeof raw === 'string' ? raw : '', PROVIDER);

/**
 * The lookup's reply for one number, read as the platform's track interface. The page also reads the reply one array
 * deeper, so that is unwrapped. The no-row answer is the not-found the page shows, for an order without scans too.
 */
export function parseSenseUnitedReply(body: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeSenseUnitedNumber(raw);
  const text = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch (cause) {
    if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`, { cause });
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`, { cause });
  }
  if (Array.isArray(payload) && payload.length === 1 && Array.isArray(payload[0])) payload = payload[0];
  const result = parseHualeiTrack(payload, number, TENANT, readAt);
  if (!result) throw new NotFoundError(CARRIER, `${PROVIDER} has no parcel under this number`);
  return result;
}

/** One lookup: the form's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readSenseUnited(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, {
    method: 'POST', signal, body: `documentCode=${encodeURIComponent(number)}&action=order_position_find`,
    headers: { Accept: '*/*', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest',
      'User-Agent': userAgentOf(options.userAgent), Referer: PAGE },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410, 429] });
  if (response.status === 429) {
    throw new RateLimitedError(CARRIER, retryAfterMs(response.headers.get('retry-after'), { dates: false, maxDigits: 6 }));
  }
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  // The interface's JSON is GBK, as the reply's header says; UTF-8 only when it says so.
  const charset = /charset=([\w-]+)/i.exec(response.headers.get('content-type') ?? '')?.[1]?.toLowerCase();
  return parseSenseUnitedReply(decodeText(bytes, charset === 'utf-8' || charset === 'utf8' ? 'utf-8' : 'gbk'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class SenseUnitedTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSenseUnitedNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readSenseUnited(number,
      { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new SenseUnitedTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeSenseUnitedNumber(number))),
  };
};
