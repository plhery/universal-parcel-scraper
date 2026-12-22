import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { trustingIntermediates } from '../../core/transport/intermediates.js';
import { isRecord } from '../../core/types.js';
import { FOREX_CARGO_AU_MAX_BYTES, normalizeForexCargoAuNumber, parseForexCargoAu, PROVIDER } from './parser.js';
import { GLOBALSIGN_R46_ALPHASSL } from './certificate.js';

const trusting = trustingIntermediates([GLOBALSIGN_R46_ALPHASSL]);

/** The tracking page, which a search posts to and which then shows the box. */
export const FOREX_CARGO_AU_PAGE = 'https://forexcargo.com.au/box-tracking';
const ORIGIN = 'https://forexcargo.com.au';
const REDIRECTS = [301, 302, 303, 307, 308];
// Laravel answers a stale form token with 419; Inertia answers a page built since with 409.
const EXPIRED = [409, 419];
const CHALLENGE = /captcha|_cf_chl_opt|cf-turnstile|\/cdn-cgi\/challenge-platform\/|<title>\s*(?:Just a moment|Access Denied|Attention Required)/i;
const PAGE_DATA = /<script data-page="app" type="application\/json">([\s\S]*?)<\/script>/;

/** The cookies a reply sets, merged over those already held. */
function keep(cookies: Map<string, string>, response: Response): void {
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(';', 1)[0]!.trim();
    const at = pair.indexOf('=');
    if (at > 0) cookies.set(pair.slice(0, at), pair.slice(at + 1));
  }
}
const cookieHeader = (cookies: Map<string, string>) => [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');

function pageOf(html: string): { version: string; token: string } {
  const [, data] = PAGE_DATA.exec(html) ?? [];
  if (!data) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Forex Cargo Australia answered with a browser check');
    throw new SchemaError(PROVIDER, 'Forex Cargo Australia tracking page no longer carries its page data');
  }
  let page: unknown;
  try {
    page = JSON.parse(data);
  } catch (cause) {
    throw new SchemaError(PROVIDER, 'Forex Cargo Australia tracking page carries unreadable page data', { cause });
  }
  const props = isRecord(page) && isRecord(page.props) ? page.props : undefined;
  if (!isRecord(page) || typeof page.version !== 'string' || typeof props?.csrfToken !== 'string' || !props.csrfToken) {
    throw new SchemaError(PROVIDER, 'Forex Cargo Australia tracking page no longer names its form token');
  }
  return { version: page.version, token: props.csrfToken };
}

export class ForexCargoAuTracker {
  readonly #fetcher: typeof fetch;

  /** The site is read trusting the intermediate its certificate needs, over the global fetch or a host's own fetcher. */
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    this.#fetcher = trusting(options.fetcher);
  }

  private async request(url: string, init: RequestInit & { headers: Record<string, string> }, cookies: Map<string, string>, signal: AbortSignal,
    deadline: number): Promise<{ response: Response; text: string }> {
    const { response, bytes } = await fetchBounded(url, { ...init, signal, headers: {
      ...init.headers, 'User-Agent': userAgentOf(this.options.userAgent), ...(cookies.size ? { Cookie: cookieHeader(cookies) } : {}),
    } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(deadline - performance.now())), maxBytes: FOREX_CARGO_AU_MAX_BYTES,
      redirect: 'manual', fetcher: this.#fetcher, allowHttpStatuses: [...REDIRECTS, 403, 404, ...EXPIRED, 429] });
    keep(cookies, response);
    const text = decodeText(bytes);
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    if (response.status === 403) {
      throw new ChallengeError(PROVIDER, CHALLENGE.test(text.slice(0, 64_000)) ? 'Forex Cargo Australia answered with a browser check'
        : 'Forex Cargo Australia refused the search', { status: 403 });
    }
    return { response, text };
  }

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    const cookies = new Map<string, string>();
    // The page opens a session and names the form's token and the page build.
    const opened = await this.request(FOREX_CARGO_AU_PAGE, { method: 'GET', headers: { Accept: 'text/html' } }, cookies, signal, deadline);
    if (opened.response.status !== 200) {
      throw new TransportError(PROVIDER, 'Forex Cargo Australia tracking page is unavailable', { status: opened.response.status });
    }
    const { version, token } = pageOf(opened.text);
    // The form posts the digits after the AUS its field shows; the tracker keeps the box in the session and redirects to the page.
    const posted = await this.request(FOREX_CARGO_AU_PAGE, { method: 'POST', headers: {
      Accept: 'text/html', 'Content-Type': 'application/x-www-form-urlencoded', Origin: ORIGIN, Referer: FOREX_CARGO_AU_PAGE,
    }, body: new URLSearchParams({ _token: token, reference_number: number.slice(3) }).toString() }, cookies, signal, deadline);
    const location = posted.response.headers.get('location') ?? '';
    if (!REDIRECTS.includes(posted.response.status) || new URL(location, FOREX_CARGO_AU_PAGE).href !== FOREX_CARGO_AU_PAGE) {
      throw new TransportError(PROVIDER, 'Forex Cargo Australia did not take the search', { status: posted.response.status });
    }
    const shown = await this.request(FOREX_CARGO_AU_PAGE, { method: 'GET', headers: {
      Accept: 'text/html, application/xhtml+xml', 'X-Inertia': 'true', 'X-Inertia-Version': version, 'X-Requested-With': 'XMLHttpRequest',
      Referer: FOREX_CARGO_AU_PAGE,
    } }, cookies, signal, deadline);
    if (shown.response.status !== 200 || shown.response.headers.get('x-inertia') !== 'true') {
      throw new TransportError(PROVIDER, 'Forex Cargo Australia did not show the search', { status: shown.response.status });
    }
    let page: unknown;
    try {
      page = JSON.parse(shown.text);
    } catch (cause) {
      throw new SchemaError(PROVIDER, 'Forex Cargo Australia returned a page that is not JSON', { cause });
    }
    return parseForexCargoAu(page, number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeForexCargoAuNumber(raw);
    // A search that fails to reach the site, hangs or meets a page built in between is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: PROVIDER, budgetMs: context.budgetMs ?? 20_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new ForexCargoAuTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: PROVIDER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
