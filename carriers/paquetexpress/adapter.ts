import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import {
  normalizePaquetexpressNumber, PAQUETEXPRESS_MAX_BYTES, paquetexpressBranch, paquetexpressBranchCode, parsePaquetexpress, PROVIDER,
} from './parser.js';

const SERVICE = 'https://cc.paquetexpress.com.mx/ptxws/rest/api/v1/';
// The history service Paquetexpress's tracking page asks for each number.
export const PAQUETEXPRESS_ENDPOINT = `${SERVICE}guia/historico/`;
// The two requests that give the branch a parcel waits at: optional, so they share a short
// bound and never the parcel's whole budget.
const BRANCH_TIMEOUT_MS = 4_000;
// The access token the tracking page and the Android app send with every
// lookup, the same for every visitor.
const PAGE_TOKEN = '@1@2@3@4@5'; // gitleaks:allow
const REDIRECTS = [301, 302, 303, 307, 308];
// A missing route is not a missing parcel: an unknown number gets an empty list with HTTP 200.
const GONE = [404, 410];
// The reply is a JSONP call whose argument is the list of rows.
const WRAPPER = /^\s*Resultado\(([\s\S]*)\)\s*;?\s*$/;
// A challenge page, which can come instead of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|captcha|<title>\s*(?:Just a moment|Attention Required|Access Denied)/i;

export function paquetexpressTrackingUrl(raw: string): string {
  return `${PAQUETEXPRESS_ENDPOINT}${normalizePaquetexpressNumber(raw)}/${PAGE_TOKEN}?source=WEBPAGE`;
}

/** A parcel's newest scan, the only row that carries its destination branch's code. */
export function paquetexpressLatestUrl(raw: string): string {
  return `${PAQUETEXPRESS_ENDPOINT}ultimoevento/${normalizePaquetexpressNumber(raw)}/${PAGE_TOKEN}?source=WEBPAGE`;
}

/** A branch's name and address, by its code. */
export function paquetexpressBranchUrl(code: string): string {
  return `${SERVICE}sucursal/${encodeURIComponent(code)}/${PAGE_TOKEN}?source=WEBPAGE`;
}

function rows(body: string): unknown {
  const wrapped = WRAPPER.exec(body);
  try {
    if (!wrapped) throw new SyntaxError('not a Resultado(...) call');
    return JSON.parse(wrapped[1]!);
  } catch (error) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Paquetexpress answered with a browser challenge', { cause: error });
    throw new SchemaError(PROVIDER, 'Paquetexpress returned a reply that is not its row list', { cause: error });
  }
}

export class PaquetexpressTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async #rows(url: string, signal: AbortSignal, timeoutMs: number): Promise<unknown> {
    // The page sends no cookie; the service rejects a request whose Accept
    // header it cannot parse, so it gets the page's own.
    const { response, bytes } = await fetchBounded(url, { method: 'GET', signal, headers: {
      Accept: 'application/json, text/plain, */*', 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: PAQUETEXPRESS_MAX_BYTES, redirect: 'manual',
      allowHttpStatuses: [...REDIRECTS, ...GONE], fetcher: this.options.fetcher });
    if (REDIRECTS.includes(response.status)) throw new IndeterminateError(PROVIDER, 'Paquetexpress moved its tracking service');
    if (GONE.includes(response.status)) throw new TransportError(PROVIDER, 'Paquetexpress tracking service is unavailable');
    return rows(decodeText(bytes));
  }

  /** The branch a parcel waits at, as the page finds it. The parcel is found without it: only a cancellation ends the lookup. */
  async #branch(raw: string, signal: AbortSignal, timeoutMs: number): Promise<string> {
    if (timeoutMs < 100) return '';
    const deadline = performance.now() + timeoutMs;
    try {
      const code = paquetexpressBranchCode(await this.#rows(paquetexpressLatestUrl(raw), signal, timeoutMs), raw);
      return code ? paquetexpressBranch(await this.#rows(paquetexpressBranchUrl(code), signal, deadline - performance.now()), code) : '';
    } catch {
      signal.throwIfAborted();
      return '';
    }
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const url = paquetexpressTrackingUrl(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const deadline = performance.now() + timeoutMs;
      const result = parsePaquetexpress(await this.#rows(url, signal, timeoutMs), raw);
      if (result.current_stage !== 'ready_for_pickup') return result;
      const branch = await this.#branch(raw, signal, Math.min(BRANCH_TIMEOUT_MS, (deadline - performance.now()) / 2));
      return branch ? { ...result, pickup_point: branch } : result;
    };
    // A request that fails to reach Paquetexpress, or hangs, gets one more
    // try: the first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: 'paquetexpress', budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PaquetexpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'paquetexpress', recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizePaquetexpressNumber(number))),
  };
};
