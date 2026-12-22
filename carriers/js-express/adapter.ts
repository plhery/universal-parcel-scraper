import { load } from '../../core/transport/html.js';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, IndeterminateError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { HoldKind } from '../../core/runner/holds.js';
import { runSteps, singleFlight, type StepContext } from '../../core/runner/index.js';
import { isNetworkFailure } from '../../core/runner/networkRetry.js';
import { paused } from '../../core/runner/pause.js';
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
/**
 * The gateway's 429 page often passes within seconds, whatever our own pace, the first lookup after a quiet spell
 * included: a lookup a few seconds later answers more often than not. So up to two more are sent, each after a
 * pause, when the budget leaves it time to answer, and only the last refusal starts the rest.
 */
const REFUSAL_PAUSE_MS = 3_000;
const AFTER_PAUSE_MS = 5_000;
const REFUSAL_RETRIES = 2;
class GatewayRefusal extends RateLimitedError {}

/**
 * Lookups sent together meet the 429 page far more often than lookups sent one after another, so each transport
 * sends one at a time.
 */
const turns = new WeakMap<object, ReturnType<typeof singleFlight>>();

/**
 * The rest after that 429 page. The gateway refuses lookups with it through China's day, however seldom they
 * come: most from 02:00 to 06:00 UTC, around midday in China, often until about 18:00 UTC, and seldom in China's
 * early morning. Its refusals come in spells of a few seconds to half a minute, an idle address gets them too, and
 * the lookup after a spell answers. After a lookup's third refusal, the lookups sent through the same transport
 * rest: they send nothing and fail as our own pacing, with the wait, so the caller asks again once the rest ends.
 * Each refusal that follows doubles the rest, up to the longest; a reply ends the spell. A rest longer than a spell
 * only turns lookups the gateway would answer into our own pacing.
 */
const FIRST_REST_MS = 30_000;
const LONGEST_REST_MS = 2 * 60_000;
interface Spell { until: number; restMs: number }
/** Each transport's spell, by the fetcher the host gives every tracker. */
const spells = new WeakMap<object, Spell>();
/** A spell saved before a restart, when the host keeps adapters' holds: every transport keeps it. */
const takenUp: Spell = { until: 0, restMs: 0 };
const restHolds = new HoldKind('js-express-rest', (_key, until, value) => {
  takenUp.until = Math.max(takenUp.until, Math.min(until, Date.now() + LONGEST_REST_MS));
  if (typeof value === 'number' && Number.isFinite(value)) takenUp.restMs = Math.min(LONGEST_REST_MS, Math.max(takenUp.restMs, value));
});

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

  private get spell(): Spell {
    const transport = this.options.fetcher ?? globalThis.fetch;
    let spell = spells.get(transport);
    if (!spell) spells.set(transport, spell = { until: 0, restMs: 0 });
    return spell;
  }

  private get turn(): ReturnType<typeof singleFlight> {
    const transport = this.options.fetcher ?? globalThis.fetch;
    let turn = turns.get(transport);
    if (!turn) turns.set(transport, turn = singleFlight());
    return turn;
  }

  /** How long the lookups rest still, in milliseconds; zero when they may ask. */
  private resting(): number {
    return Math.max(0, Math.max(this.spell.until, takenUp.until) - Date.now());
  }

  /** The 429 page met: the rest it starts, or what is left of the one a lookup sent before it began met. */
  private refused(): number {
    const left = this.resting();
    if (left > 0) return left;
    const spell = this.spell;
    const restMs = Math.max(spell.restMs, takenUp.restMs);
    spell.restMs = restMs ? Math.min(LONGEST_REST_MS, restMs * 2) : FIRST_REST_MS;
    spell.until = Date.now() + spell.restMs;
    restHolds.save('lookup', spell.until, spell.restMs);
    return spell.restMs;
  }

  /** A reply after the rest: the spell is over. */
  private answered(): void {
    if (this.resting() > 0) return;
    this.spell.restMs = 0;
    takenUp.restMs = 0;
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeJsExpressNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number, deadline?: number): Promise<CarrierResult> => {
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
          if (deadline !== undefined && deadline - performance.now() >= REFUSAL_PAUSE_MS + AFTER_PAUSE_MS) {
            throw new GatewayRefusal(PROVIDER, REFUSAL_PAUSE_MS, 'JS Express refused the lookup for a moment', { cause: error });
          }
          throw new RateLimitedError(PROVIDER, this.refused(), 'JS Express is rate limiting its lookup', { cause: error });
        }
        if (error instanceof SchemaError && WEB_PAGE.test(body)) {
          throw new TrackerPage(PROVIDER, 'JS Express answered with a web page instead of its lookup', { cause: error });
        }
        throw error;
      }
      this.answered();
      return parseJsExpress(reply, number);
    };
    // Each request may take as long as the tracker takes to answer, within the budget: a shorter
    // first attempt times out before a slow answer. One that fails to reach the tracker, hangs or
    // gets that web page gets one more try in the time left, and a challenge leaves the rest to the browser.
    // One refused by the gateway's 429 page gets up to two more, each after a pause. Waiting for the transport's
    // turn spends the step's time.
    const lookup = ({ signal, remainingMs }: StepContext, last = false) => {
      const deadline = performance.now() + remainingMs;
      return this.turn(() => {
        const left = this.resting();
        if (left > 0) {
          throw new RateLimitedError(PROVIDER, left, 'JS Express refused a lookup moments ago; no lookup until its rest ends', { reason: 'self_paced' });
        }
        const remaining = deadline - performance.now();
        if (remaining < 1) throw new BudgetExceededError(PROVIDER, remainingMs);
        return read(signal, Math.min(LOOKUP_MS, remaining), last ? undefined : deadline);
      }, signal);
    };
    return runSteps({ carrier: 'js-express', budgetMs: context.budgetMs ?? (this.options.trawl ? 60_000 : 2 * LOOKUP_MS), signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: context => lookup(context) },
      { id: 'retry', recovers: error => error instanceof TrackerPage || error instanceof GatewayRefusal || isNetworkFailure(error),
        run: async context => {
          const deadline = performance.now() + context.remainingMs;
          let previous = context.previousError;
          for (let tries = 1; ; tries += 1) {
            if (previous instanceof GatewayRefusal && !await paused(REFUSAL_PAUSE_MS, context.signal)) throw previous;
            try {
              return await lookup({ ...context, remainingMs: deadline - performance.now() }, tries === REFUSAL_RETRIES);
            } catch (error) {
              if (!(error instanceof GatewayRefusal) || tries === REFUSAL_RETRIES) throw error;
              previous = error;
            }
          }
        } },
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
