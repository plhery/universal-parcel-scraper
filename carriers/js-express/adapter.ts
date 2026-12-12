import { load } from 'cheerio';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps, type StepContext } from '../../core/runner/index.js';
import { isNetworkFailure } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import type { TrawlClient } from '../../core/transport/trawl.js';
import { trawlPageStep } from '../../core/transport/trawlPage.js';
import { JS_EXPRESS_MAX_BYTES, jsExpressReply, normalizeJsExpressNumber, normalizeJsExpressRecognizable, parseJsExpress, PROVIDER } from './parser.js';

/** The English tracking page, whose script posts the number to the lookup as `card_num`. */
export const JS_EXPRESS_PAGE = 'https://www.js-exp.com/EN/index.php?page=19';
/** The lookup that page makes. It answers JSON, with the destination courier's number. */
export const JS_EXPRESS_TRACKER = 'https://www.js-exp.com/EN/index.php?c=trace';
/** One request's time: the tracker can take twelve seconds to answer a known waybill and seven an unknown one. */
const LOOKUP_MS = 20_000;
const REDIRECTS = [301, 302, 303, 307, 308];
// A missing route is not a missing parcel: the lookup answers unknown numbers itself.
const GONE = [404, 410];
// A web page, not a challenge, where the lookup's JSON belongs.
const WEB_PAGE = /^\s*<(?:!doctype|html)\b/i;
// nginx's own refusal before the lookup, which reaches the client as HTTP 200: another try at once gets it again.
const TOO_MANY = /<title>\s*429 Too Many Requests\s*<\/title>/i;
/** That web page: the tracker failing for a moment, which the next lookup gets past. */
class TrackerPage extends TransportError {}

/** The API serves JSON as HTML, so a browser can wrap its text in a document. */
function browserReply(html: string): unknown {
  try { return jsExpressReply(html); } catch (error) {
    // Preserve an identified challenge, empty response or malformed plain JSON.
    if (!(error instanceof SchemaError) || !/^\s*<(?:!doctype|html|body|pre)\b/i.test(html)) throw error;
    const $ = load(html);
    const body = $('body'), elements = body.children();
    const text = elements.length === 0 ? body.text()
      : elements.length === 1 && elements.is('pre') && elements.children().length === 0
        && body.text().trim() === elements.text().trim() ? elements.text() : null;
    // A rendered form or nested markup is not the API's original JSON text.
    if (text === null) throw error;
    return jsExpressReply(text.trim());
  }
}

export class JsExpressTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string; trawl?: TrawlClient | null } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeJsExpressNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(JS_EXPRESS_TRACKER, { method: 'POST', signal, headers: {
        Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded',
        // The lookup refuses a request whose referrer is not the tracking page, and then answers anyway.
        Referer: JS_EXPRESS_PAGE, 'X-Requested-With': 'XMLHttpRequest', 'User-Agent': userAgentOf(this.options.userAgent),
      }, body: new URLSearchParams({ card_num: number }).toString() }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        maxBytes: JS_EXPRESS_MAX_BYTES, redirect: 'manual', allowHttpStatuses: [...REDIRECTS, ...GONE], fetcher: this.options.fetcher });
      if (REDIRECTS.includes(response.status)) throw new IndeterminateError(PROVIDER, 'JS Express sent the lookup to another page');
      if (GONE.includes(response.status)) throw new TransportError(PROVIDER, 'The JS Express tracker is unavailable', { status: response.status });
      const body = decodeText(bytes);
      let reply: unknown;
      try { reply = jsExpressReply(body); } catch (error) {
        // Now and then the lookup answers HTTP 200 with a web page, the tracker or a gateway before it failing, and the
        // next lookup answers again: the tracker is unavailable, its JSON has not changed.
        if (error instanceof SchemaError && WEB_PAGE.test(body) && TOO_MANY.test(body)) {
          throw new RateLimitedError(PROVIDER, undefined, 'JS Express is rate limiting its lookup', { cause: error });
        }
        if (error instanceof SchemaError && WEB_PAGE.test(body)) {
          throw new TrackerPage(PROVIDER, 'JS Express answered with a web page instead of its lookup', { cause: error });
        }
        throw error;
      }
      return parseJsExpress(reply, number);
    };
    // Each request may take as long as the tracker takes to answer, within the budget: a shorter
    // first attempt times out before a slow answer. One that fails to reach the tracker, hangs or
    // gets that web page gets one more try in the time left, and a challenge leaves the rest to the browser.
    const lookup = ({ signal, remainingMs }: StepContext) => read(signal, Math.min(LOOKUP_MS, remainingMs));
    return runSteps({ carrier: 'js-express', budgetMs: context.budgetMs ?? (this.options.trawl ? 60_000 : 2 * LOOKUP_MS), signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: lookup },
      { id: 'retry', recovers: error => error instanceof TrackerPage || isNetworkFailure(error), run: lookup },
      // The same guest lookup accepts a whole-number GET, without a form or token.
      trawlPageStep({ ...this.options, provider: PROVIDER,
        url: `${JS_EXPRESS_TRACKER}&card_num=${encodeURIComponent(number)}`, maxBytes: JS_EXPRESS_MAX_BYTES,
        parse: html => parseJsExpress(browserReply(html), number) }),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new JsExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent, trawl: environment.trawl });
  const http = new JsExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'js-express', recordsSteps: true, steps: ['direct', 'retry', 'trawl'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => http.fetch(number, context),
      // Recognition asks about waybills and JCH's references, which the catalog offers JS Express for:
      // another order number names no carrier.
      () => accepted(() => normalizeJsExpressRecognizable(number))),
  };
};
