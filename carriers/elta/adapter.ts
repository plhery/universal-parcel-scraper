import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { ELTA_MAX_BYTES, normalizeEltaNumber, parseElta, parseEltaCourier, PROVIDER } from './parser.js';

// The tracking page on www.elta.gr posts the codes it looks up here.
export const ELTA_ENDPOINT = 'https://www.elta.gr/trackApi';
// The search page on www.elta-courier.gr posts the voucher it looks up here.
export const ELTA_COURIER_ENDPOINT = 'https://www.elta-courier.gr/track.php';
// The tracker's language switch: 2 is English, 1 Greek.
const ENGLISH = '2';
// An Akamai block page, which can come back with HTTP 200.
const BLOCKED = /<title>\s*Access Denied|errors\.edgesuite\.net|bm-verify|sec-if-cpt/i;

export class EltaTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeEltaNumber(raw);
    const post = async (url: string, form: string[][], name: string, signal: AbortSignal, timeoutMs: number): Promise<unknown> => {
      let bytes: Uint8Array;
      try {
        ({ bytes } = await fetchBounded(url, { method: 'POST', signal, headers: {
          Accept: 'application/json, text/javascript, */*; q=0.01',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'User-Agent': userAgentOf(this.options.userAgent),
        }, body: new URLSearchParams(form).toString() },
        { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: ELTA_MAX_BYTES, fetcher: this.options.fetcher }));
      } catch (error) {
        // A missing route is not a missing item: the trackers answer unknown codes in their reply.
        if (error instanceof UpstreamHttpError && [404, 410].includes(error.status)) {
          throw new TransportError(PROVIDER, `${name} tracking endpoint is unavailable`, { cause: error });
        }
        throw error;
      }
      const text = decodeText(bytes).replace(/^\uFEFF/, '').trim();
      // The pages show nothing for an empty reply.
      if (!text) throw new IndeterminateError(PROVIDER, `${name} returned an empty reply`);
      try { return JSON.parse(text) as unknown; }
      catch (cause) {
        if (BLOCKED.test(text.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${name} answered with a block page`, { cause });
        throw new SchemaError(PROVIDER, `${name} returned invalid tracking JSON`, { cause });
      }
    };
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => parseElta(
      await post(ELTA_ENDPOINT, [['code[]', number], ['in_lang', ENGLISH]], 'ELTA', signal, timeoutMs), number);
    // A courier voucher can have scans on ELTA Courier's tracker before ELTA's has any: the voucher made or on its
    // way from the station that took it in, while ELTA's answers "No Tracking History" or lists it without a scan.
    const readCourier = async (signal: AbortSignal, timeoutMs: number, before: unknown): Promise<CarrierResult> => {
      try {
        return parseEltaCourier(await post(ELTA_COURIER_ENDPOINT, [['number', number], ['s', '0']], 'ELTA Courier', signal, timeoutMs), number);
      } catch (error) {
        // A voucher ELTA lists is not missing because ELTA Courier does not know it.
        throw error instanceof NotFoundError && before instanceof NoHistoryError ? before : error;
      }
    };
    // A request that fails to reach ELTA, or hangs, gets one more try: the
    // first gets half of the budget, so the retry fits in the rest. An item
    // ELTA has no scan for is asked of ELTA Courier with what is left.
    return runSteps({ carrier: 'elta', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
      { id: 'courier', recovers: (error) => error instanceof NotFoundError || error instanceof NoHistoryError,
        run: ({ signal, remainingMs, previousError }) => readCourier(signal, remainingMs, previousError) },
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new EltaTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'elta', recordsSteps: true, steps: ['direct', 'retry', 'courier'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeEltaNumber(number))),
  };
};
