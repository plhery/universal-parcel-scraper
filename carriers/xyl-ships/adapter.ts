import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded } from '../../core/transport/boundedFetch.js';
import { userAgentOf } from '../../core/transport/userAgent.js';
import { normalizeXylShipsNumber, parseXylShips, PROVIDER, XYL_SHIPS_ENDPOINT } from './parser.js';

export class XylShipsTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; userAgent?: string; recorder?: StepRecorder } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeXylShipsNumber(raw);
    // Readers type a waybill without the suffix the tracker needs: a bare XLWL number asks with EXP, then EX, and a bare NUDE one with EX.
    const asked = /^XLWL\d{10}$/.test(number) ? [`${number}EXP`, `${number}EX`] : /^NUDE\d{10}$/.test(number) ? [`${number}EX`] : [number];
    const readWhole = async (whole: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const url = XYL_SHIPS_ENDPOINT + '?' + new URLSearchParams({ transfer_no: whole, documentCode: whole }).toString();
      const { response, bytes } = await fetchBounded(url, { signal,
        headers: { Accept: 'application/json', 'User-Agent': userAgentOf(this.options.userAgent),
          Origin: 'https://xylships.com', Referer: 'https://xylships.com/' },
      }, { provider: PROVIDER, fetcher: this.options.fetcher, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
        maxBytes: 1024 * 1024, redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 401, 403, 404, 410] });
      signal.throwIfAborted();
      if (response.status === 401 || response.status === 403) throw new ChallengeError(PROVIDER, 'XYL-Ships refused public tracking');
      if (response.status !== 200) throw new TransportError(PROVIDER, 'XYL-Ships tracking is unavailable', { status: response.status });
      const text = decodeText(bytes).replace(/^\uFEFF/, '');
      if (response.headers.get('cf-mitigated') === 'challenge' || /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Access Denied|Attention Required)|verify (?:that )?you are human/i.test(text.slice(0, 64_000))) {
        throw new ChallengeError(PROVIDER, 'XYL-Ships returned browser verification');
      }
      let payload: unknown;
      try { payload = JSON.parse(text); } catch { throw new SchemaError(PROVIDER, 'XYL-Ships returned a reply that is not JSON'); }
      const result = parseXylShips(payload, whole);
      return whole === number ? result : { ...result, canonical_tracking_number: whole };
    };
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const deadline = Date.now() + timeoutMs;
      for (const [index, whole] of asked.entries()) {
        try {
          return await readWhole(whole, signal, (deadline - Date.now()) / (asked.length - index));
        } catch (error) {
          if (!(error instanceof NotFoundError) || index === asked.length - 1) throw error;
        }
      }
      throw new NotFoundError(PROVIDER);
    };
    return runSteps({ carrier: 'xyl-ships', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = environment => {
  const tracker = new XylShipsTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent, recorder: environment.recorder });
  return { id: 'xyl-ships', recordsSteps: true, steps: ['direct', 'retry'], track: (input, context) => tracker.fetch(input.number, context) };
};
