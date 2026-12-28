import makeFetchCookie from 'fetch-cookie';
import { CookieJar } from 'tough-cookie';
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { BudgetExceededError, ChallengeError, IndeterminateError, SchemaError } from '../../core/errors/index.js';
import { DirectRest } from '../../core/runner/directRest.js';
import { serviceTag } from '../../core/runner/holds.js';
import { PageRest } from '../../core/runner/pageRest.js';
import { ReadWindow } from '../../core/runner/readWindow.js';
import { runSteps } from '../../core/runner/index.js';
import { browserContextProxy } from '../../core/transport/browserRouteTrial.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { fetchBounded, parseJsonBytes } from '../../core/transport/index.js';
import type { TrawlClient } from '../../core/transport/trawl.js';
import { CORREIOS_PAGE, correiosBrowser } from './browser.js';
import { CorreiosOcr } from './ocr.js';
import { isCorreiosCaptchaError, normalizeCorreiosNumber, parseCorreios } from './parser.js';

const ORIGIN = 'https://rastreamento.correios.com.br';
const HOME = CORREIOS_PAGE;
const IMAGE = `${ORIGIN}/core/securimage/securimage_show.php`;
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
type Solver = (bytes: Uint8Array, signal: AbortSignal) => Promise<string>;

/**
 * How many browser reads go to Correios in a burst, through every address together. Correios answers an address's
 * eighth read within about two minutes with HTTP 429. The browser service can take the second address by itself, so
 * the two share this cap, one short of the seven Correios allows: the service can read a parcel twice.
 */
export const CORREIOS_BURST_READS = 6;
export const CORREIOS_BURST_WINDOW_MS = 135_000;
/** How many of them one address sends in any ten minutes: Correios answered up to sixteen, spread out. */
export const CORREIOS_BROWSER_READS = 9;
export const CORREIOS_BROWSER_WINDOW_MS = 10 * 60_000;
/** The time a read that waited for its turn keeps for itself: one takes seven seconds, ten at most as a rule. */
const READ_MS = 12_000;

export class CorreiosTracker {
  private readonly ocr = new CorreiosOcr();
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; solveCaptcha?: Solver; trawl?: TrawlClient | null;
    /** A proxy the browser service can also open the tracker through: a second address, with a window of its own. */
    browserProxy?: string | null; } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}) {
    const number = normalizeCorreiosNumber(raw);
    const trawl = this.options.trawl ?? null;
    const budgetMs = context.budgetMs ?? (trawl ? 45_000 : 20_000);
    // Behind Turnstile the direct read only costs a request: the browser step reads the parcel.
    const rest = new DirectRest('correios-br', trawl);
    const page = new PageRest('correios-br', trawl);
    return runSteps({ carrier: 'correios-br', budgetMs, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [{ id: 'direct', enabled: !rest.resting, run: async ({ signal, remainingMs }) => {
      // The page check is quick; the browser step needs the rest.
      const deadline = performance.now() + (trawl ? Math.min(remainingMs, 10_000, Math.max(1, Math.floor(remainingMs * 0.3))) : remainingMs);
      const check = () => {
        signal.throwIfAborted();
        const left = deadline - performance.now();
        if (left <= 0) throw new BudgetExceededError('Correios', budgetMs);
        return Math.max(1, Math.floor(left));
      };
      const fetcher = makeFetchCookie(this.options.fetcher ?? fetch, new CookieJar());
      const request = async (url: string | URL, maxBytes: number) => {
        const result = await fetchBounded(url, { signal, headers: { 'User-Agent': USER_AGENT, Referer: HOME } }, {
          provider: 'Correios', timeoutMs: check(), maxBytes, fetcher, allowHttpStatuses: [404, 410],
        });
        check();
        if (result.response.status !== 200) throw new IndeterminateError('Correios', 'Correios tracking endpoint is unavailable');
        return result;
      };
      // A fresh jar binds this parcel's CAPTCHA to this lookup, never another user.
      const home = await request(HOME, 100_000);
      // The portal moved its query behind Cloudflare Turnstile, which only a browser passes: the
      // query is then a POST its token must accompany, and the old one is refused with HTTP 405.
      if (/\bcf-turnstile\b/.test(new TextDecoder().decode(home.bytes))) {
        rest.refused();
        throw new ChallengeError('Correios', 'Correios requires a Turnstile browser check');
      }
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const image = await request(IMAGE, 100_000);
        if (!image.response.headers.get('content-type')?.toLowerCase().startsWith('image/png')) {
          throw new ChallengeError('Correios', 'Correios returned no text CAPTCHA image');
        }
        const answer = await (this.options.solveCaptcha ?? this.ocr.solve.bind(this.ocr))(image.bytes, signal);
        check();
        if (!/^[a-z0-9]{4,6}$/.test(answer)) {
          if (attempt === 0) continue;
          throw new ChallengeError('Correios', 'Correios text CAPTCHA could not be read');
        }
        const url = new URL(`${ORIGIN}/app/resultado.php`);
        url.search = new URLSearchParams({ objeto: number, captcha: answer, mqs: 'S' }).toString();
        const { bytes } = await request(url, 1_000_000);
        let payload: unknown;
        try { payload = parseJsonBytes(bytes, 'Correios'); }
        catch (cause) { throw new SchemaError('Correios', 'Correios returned invalid tracking JSON', { cause }); }
        if (isCorreiosCaptchaError(payload) && attempt === 0) continue;
        return parseCorreios(payload, number, true);
      }
      throw new ChallengeError('Correios', 'Correios rejected the text CAPTCHA');
    } }, { id: 'trawl', enabled: !!trawl, recovers: error => error instanceof ChallengeError,
      run: ({ signal, remainingMs }) => page.read('Correios', async () => {
        const service = trawl!.endpoint?.href;
        if (!service) return correiosBrowser(trawl!, number, signal, remainingMs);
        const started = performance.now();
        const burst = new ReadWindow('Correios', `correios-br ${serviceTag(service)} burst`, CORREIOS_BURST_READS, CORREIOS_BURST_WINDOW_MS);
        const window = (address: string) => new ReadWindow('Correios', `correios-br ${serviceTag(address)}`,
          CORREIOS_BROWSER_READS, CORREIOS_BROWSER_WINDOW_MS, burst);
        const own = window(service);
        // The second address takes a read only when its turn comes before the service's own.
        const proxy = this.options.browserProxy ?? null;
        const second = proxy === null ? null : window(`${service} ${proxy}`);
        const routed = second !== null && second.waitMs() < own.waitMs();
        await (routed ? second : own).take(remainingMs, signal, READ_MS);
        return correiosBrowser(trawl!, number, signal, remainingMs - (performance.now() - started), routed ? proxy : null);
      }) }]);
  }

  close() { return this.ocr.close(); }
}

export const adapter: AdapterFactory = (environment) => {
  const browserProxy = environment.env.CORREIOS_BROWSER_PROXY_URL?.trim() || null;
  // Checked here, so a mistyped proxy fails at setup with a message that leaves its value out.
  if (browserProxy) browserContextProxy(browserProxy);
  const tracker = new CorreiosTracker({ fetcher: environment.fetcher, recorder: environment.recorder, trawl: environment.trawl, browserProxy });
  return { id: 'correios-br', recordsSteps: true, steps: ['direct', 'trawl'], track: (input, context) => tracker.fetch(input.number, context) };
};
