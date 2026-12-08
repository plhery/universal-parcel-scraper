import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, RateLimitedError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import {
  ANDESMAR_MAX_BYTES, type AndesmarGuide, guideText, isGenericFailure, normalizeAndesmarGuide, parseAndesmar, PROVIDER,
  readAndesmarGuide, readAndesmarHistory,
} from './parser.js';

export { normalizeAndesmarGuide, parseAndesmar, readAndesmarGuide, readAndesmarHistory } from './parser.js';

const SERVICE = 'https://andesmarcargas.com/PaginaAE/WebServices/SeguimientoOnline.asmx';
/** The service the tracking page asks for the guide's row. */
export const ANDESMAR_SEARCH = `${SERVICE}/SeguimientoOnline`;
/** The service the tracking page asks for the guide's history. */
export const ANDESMAR_HISTORY = `${SERVICE}/GuiaDetalleHistorico`;
/** The tracking page, sent as the referrer. */
export const ANDESMAR_PAGE = 'https://andesmarcargas.com/seguimiento';
const REDIRECTS = [301, 302, 303, 307, 308];

// The bodies the tracking page's script writes, in its quoting. Every part is letters or digits.
const searchBody = (guide: AndesmarGuide) =>
  `{'cb':'','nroGuia':'${guideText(guide)}','nroRemito':'','nroOrdenRetiro':'','nroCliente':'','usuarioWebId':'','nroSeguimiento':'','codCliente':''}`;
const historyBody = (guide: AndesmarGuide) =>
  `{'TipoGuia':'${guide.letter}','NroGuia':${Number(guide.number)},'NroSucursal':${Number(guide.branch)}}`;

export class AndesmarTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const guide = normalizeAndesmarGuide(raw);
    const post = async (url: string, body: string, signal: AbortSignal, timeoutMs: number) => {
      const { response, bytes } = await fetchBounded(url, { method: 'POST', signal, body,
        headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', Referer: ANDESMAR_PAGE,
          'User-Agent': userAgentOf(this.options.userAgent) } },
      { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: ANDESMAR_MAX_BYTES, redirect: 'manual',
        fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 401, 403, 404, 405, 410, 429, 500] });
      const text = decodeText(bytes, 'utf-8');
      if (response.status === 429) throw new RateLimitedError(PROVIDER);
      if ([401, 403].includes(response.status)) throw new ChallengeError(PROVIDER, `${PROVIDER} refused its guest request`, { status: response.status });
      if (response.status === 500 && !isGenericFailure(text)) throw new TransportError(PROVIDER, `${PROVIDER} service failed`, { status: 500 });
      if (response.status !== 200 && response.status !== 500) throw new TransportError(PROVIDER, `${PROVIDER} service moved`, { status: response.status });
      return { failed: response.status === 500, text };
    };

    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const started = performance.now();
      const left = () => timeoutMs - (performance.now() - started);
      const search = await post(ANDESMAR_SEARCH, searchBody(guide), signal, timeoutMs);
      if (search.failed) {
        throw new IndeterminateError(PROVIDER, `${PROVIDER} search failed for the guide, as it does for one it does not hold`,
          { reason: 'portal_not_found' });
      }
      const row = readAndesmarGuide(search.text, guide);
      // The page shows the guide's state alone when its history service fails, as it does for a
      // guide without states.
      const history = await post(ANDESMAR_HISTORY, historyBody(row.guide), signal, left());
      const events: CarrierEvent[] = history.failed ? [] : readAndesmarHistory(history.text, row.id);
      return parseAndesmar(row, events);
    };
    // A request that fails to reach the site, or hangs, gets one more try: the first gets half of
    // the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'andesmar-cargas', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new AndesmarTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'andesmar-cargas', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
