/**
 * PotatoShip's (小薯物流) tracking page, `trackorder.potatoship.com/?order=<n>`, asks a Google Apps Script web app for
 * the order: `GET <script>/exec?order=<n>`, which Google answers with a redirect to the script's output on
 * `script.googleusercontent.com`. The output is `{ok, error}` or `{ok, result}`: `ok` false with `NOT_FOUND` for an
 * order the firm does not hold, or the order's `stage` (PROCESSING, LEFT, FLIGHT, CUSTOMS or LASTMILE), its `events`
 * (`code` and `date`, newest first), and, once it clears customs, the local carrier's name (`carrier`) and number
 * (`tracking`).
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { statusMap } from './status.js';

const CARRIER = 'potatoship';
const PROVIDER = 'PotatoShip';
const PAGE = 'https://trackorder.potatoship.com/';
// The web app the page asks, as its script names it.
const LOOKUP = 'https://script.google.com/macros/s/AKfycbz9WRznW7k8lPONAmuF7QBPnTH8QLzpYs80jbMO6Ypv1lP2k5UWgrG5o0sS1gqxzf8P/exec';
// Google hands the script's output over on this host only.
const OUTPUT_HOST = 'script.googleusercontent.com';
const MAX_BYTES = 128 * 1024;
const MAX_ROWS = 50;
// The page's own rule for an order number in its address: letters, then digits ("B17655").
const NUMBER = /^[A-Z]{1,6}\d{1,12}$/;
// A date the script writes: an instant with its offset, a wall clock, or a day.
const STATED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const WALL = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|accounts\.google\.com\/ServiceLogin/i;
// The page's wording for each stage, which the history keeps.
const LABEL: Record<string, string> = {
  PROCESSING: '訂單處理中 Order Processing',
  LEFT: '貨物出庫 Left origin facility',
  FLIGHT: '航班起飛 Flight Departed',
  CUSTOMS: '貨物清關中 Customs Clearance',
  LASTMILE: '尾程物流 Local carrier',
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const pad = (value: string) => value.padStart(2, '0');

/** A PotatoShip order number, upper case and without spaces. */
export function normalizePotatoshipNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 40 ? raw.normalize('NFKC').toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} order numbers are letters followed by digits`);
  return number;
}

/** A row's clock: its instant when it states an offset, else its wall clock, or its day alone, as the page shows it. */
function clockOf(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  const raw = text(value, 40);
  if (STATED.test(raw) && Number.isFinite(Date.parse(raw))) return { time: raw };
  const match = WALL.exec(raw);
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row date`);
  const [, year, month, day, hour = '0', minute = '0', second = '0'] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)
    || date.getUTCHours() !== Number(hour) || date.getUTCMinutes() !== Number(minute) || Number(second) > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row date`);
  }
  const days = `${year}-${pad(month!)}-${pad(day!)}`;
  return { local_time: match[4] === undefined ? days : `${days}T${pad(hour)}:${minute}:${pad(second)}` };
}

const order = (event: CarrierEvent) => Date.parse(event.time ?? (event.local_time!.length === 10 ? `${event.local_time!}T00:00:00Z` : `${event.local_time!}Z`));

/**
 * The script's output for one number. Only `NOT_FOUND` is not found; another refusal is not read as one. The order
 * must be the one asked. Each row keeps the page's wording for its stage code and its date; the order's own stage
 * leads. The local carrier is reported with its number once the firm names one the catalog knows.
 */
export function parsePotatoshipReply(body: string, raw: string): CarrierResult {
  const number = normalizePotatoshipNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a sign-in or browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.ok !== 'boolean') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (!payload.ok) {
    if (payload.error === 'NOT_FOUND') throw new NotFoundError(CARRIER, `${PROVIDER} has no order under this number`);
    throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  }
  const result = payload.result;
  if (!isRecord(result)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid order`);
  if (text(result.order, 40).toUpperCase().replace(/\s+/gu, '') !== number) throw new SchemaError(CARRIER, `${PROVIDER} answered for another order`);
  const stageCode = text(result.stage, 20);
  if (!Object.hasOwn(LABEL, stageCode)) throw new SchemaError(CARRIER, `${PROVIDER} returned an unknown stage`);
  if (result.events != null && (!Array.isArray(result.events) || result.events.length > MAX_ROWS)) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of (result.events as unknown[] | undefined) ?? []) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
    const code = text(row.code, 20);
    if (!Object.hasOwn(LABEL, code)) throw new SchemaError(CARRIER, `${PROVIDER} returned an unknown row code`);
    const clock = clockOf(row.date);
    const key = JSON.stringify([clock, code]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ ...clock, description: LABEL[code]!, provider_code: code, stage: statusMap.stage(code, LABEL[code]!)!, stage_source: 'carrier_map' });
  }
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the order without a history`, { reason: 'listed' });
  events.sort((a, b) => order(b) - order(a));
  const latest = events[0]!;
  const stage = statusMap.stage(stageCode, LABEL[stageCode]!)!;
  const carrier = carrierIdFromName(text(result.carrier, 60));
  const handed = text(result.tracking, 60).toUpperCase().replace(/[\s-]+/gu, '');
  return {
    status: languageStageStatus(stage),
    current_stage: stage,
    current_stage_source: 'carrier_map',
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
    ...(carrier ? { delivery_carrier: carrier, ...(/^[A-Z0-9]{4,40}$/.test(handed) ? { delivery_tracking_number: handed } : {}) } : {}),
  };
}

const headers = (userAgent: string | undefined) => ({ Accept: 'application/json, text/plain, */*', Referer: PAGE, 'User-Agent': userAgentOf(userAgent) });

/** One lookup: the web app's address, the redirect Google answers with, and the script's output read for the number. */
async function readPotatoship(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const deadline = Date.now() + Math.max(1, Math.floor(timeoutMs));
  const remaining = () => Math.max(1, deadline - Date.now());
  const ask = (url: string) => fetchBounded(url, { method: 'GET', signal, headers: headers(options.userAgent) }, {
    provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: remaining(), redirect: 'manual',
    allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410],
  });
  let { response, bytes } = await ask(`${LOOKUP}?${new URLSearchParams({ order: number })}`);
  if (response.status >= 300 && response.status < 400) {
    let output: URL;
    try {
      output = new URL(response.headers.get('location') ?? '', LOOKUP);
    } catch {
      throw new SchemaError(CARRIER, `${PROVIDER} redirected the lookup to an invalid address`);
    }
    if (output.protocol !== 'https:' || output.hostname !== OUTPUT_HOST) {
      throw new TransportError(CARRIER, `${PROVIDER} redirected the lookup away from the script's output`, { status: response.status });
    }
    ({ response, bytes } = await ask(output.href));
  }
  if (response.status !== 200) {
    if (CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a sign-in or browser check`);
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parsePotatoshipReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class PotatoshipTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizePotatoshipNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readPotatoship(number,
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
  const tracker = new PotatoshipTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizePotatoshipNumber(number))),
  };
};
