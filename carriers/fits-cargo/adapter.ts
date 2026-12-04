import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { CARRIER, FITS_CARGO_MAX_BYTES, normalizeFitsCargoNumber, parseFitsCargo, PROVIDER } from './parser.js';

/** The tracking page, which carries the CSRF token its script sends and sets the cookie it belongs to. */
export const FITS_CARGO_PAGE = 'https://eightd.net/track-shipments';
/** The lookup the page's script posts the waybill to. */
export const FITS_CARGO_LOOKUP = 'https://eightd.net/track-shipments/details';
const REDIRECTS = [301, 302, 303, 307, 308];
// The page is a few dozen kilobytes.
const PAGE_MAX_BYTES = 512 * 1024;
const TOKEN = /\bcsrfToken\s*=\s*"([A-Za-z0-9]{20,100})"/;
const META_TOKEN = /<meta\s+name="csrf-token"\s+content="([A-Za-z0-9]{20,100})"/i;
const COOKIE = /^[A-Za-z0-9_-]{1,64}=[^;\s]{1,2048}$/;
// The lookup's answer for a waybill it does not hold, and for a failure alike.
const UNABLE = /^Unable to fetch tracking details right now\.?$/i;
// Bot checks a firewall could put in place of the page or the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|\/cdn-cgi\/challenge-platform\/|_Incapsula_Resource|awswaf|<title>\s*(?:Just a moment|Access Denied|Attention Required|Request Rejected)/i;

/** The cookies the page sets, as one request header. */
function cookiesOf(response: Response): string {
  return response.headers.getSetCookie().map((header) => header.split(';', 1)[0]!.trim())
    .filter((pair) => COOKIE.test(pair)).slice(0, 8).join('; ');
}

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { cause });
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
}

export class FitsCargoTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeFitsCargoNumber(raw);
    const userAgent = userAgentOf(this.options.userAgent);
    // One attempt opens the page for its token and cookie and posts the waybill with them, as the page's script does.
    const attempt = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const deadline = performance.now() + timeoutMs;
      // A request left without time fails as a timeout, which the retry can recover.
      const left = () => Math.max(1, Math.floor(deadline - performance.now()));
      const page = await fetchBounded(FITS_CARGO_PAGE, { method: 'GET', signal, headers: {
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'User-Agent': userAgent,
      } }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: PAGE_MAX_BYTES, timeoutMs: left(),
        redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 404, 410] });
      if (page.response.status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking page is unavailable`, { status: page.response.status });
      const html = decodeText(page.bytes);
      const token = TOKEN.exec(html)?.[1] ?? META_TOKEN.exec(html)?.[1];
      if (!token) {
        if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered the tracking page with a browser check`);
        throw new SchemaError(PROVIDER, `${PROVIDER} tracking page carries no CSRF token`);
      }
      const cookie = cookiesOf(page.response);

      const lookup = await fetchBounded(FITS_CARGO_LOOKUP, { method: 'POST', signal, body: JSON.stringify({ awbNo: number }), headers: {
        Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': userAgent, 'X-CSRF-TOKEN': token,
        'X-Requested-With': 'XMLHttpRequest', Referer: FITS_CARGO_PAGE, Origin: 'https://eightd.net', ...(cookie ? { Cookie: cookie } : {}),
      } }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: FITS_CARGO_MAX_BYTES, timeoutMs: left(),
        redirect: 'manual', allowHttpStatuses: [...REDIRECTS, 404, 410, 419, 422] });
      const { status } = lookup.response;
      const text = decodeText(lookup.bytes).replace(/^\uFEFF/, '').trim();
      if (status === 404) {
        const reply = json(text);
        // The tracker gives the same words for a waybill it does not hold and for a failure, so neither is not found.
        if (isRecord(reply) && typeof reply.message === 'string' && UNABLE.test(reply.message.trim())) {
          throw new IndeterminateError(PROVIDER, `${PROVIDER} could not fetch the waybill, unknown or failed`, { status });
        }
        throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status });
      }
      // The token the page just gave was refused: a fresh page is the only remedy.
      if (status === 419) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused its own page's token`, { status });
      if (status === 422) throw new SchemaError(PROVIDER, `${PROVIDER} refused the lookup request`);
      if (status !== 200) throw new TransportError(PROVIDER, `${PROVIDER} tracking lookup is unavailable`, { status });
      return parseFitsCargo(json(text), number);
    };
    // An attempt that fails to reach the tracker, or hangs, gets one more with a fresh page: the
    // first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => attempt(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => attempt(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new FitsCargoTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeFitsCargoNumber(number))),
  };
};
