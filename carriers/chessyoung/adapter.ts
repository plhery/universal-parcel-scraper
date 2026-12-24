/**
 * ChessYoung International's tracking page, `chessyoung.com/wuliu2.html` (物流查询(新版)), asks
 * `GET http://route.chessyoung.com/Home/GetRoute?QYCode=<number>` with no cookie or token. The reply is
 * `{code, message, data}`: `code` "200" with the rows in `data` (`destination`, `createDate`, `detail`; every row repeats the shipment's destination), or "400" with
 * 找不到该单号信息！ ("no information for this number") when the number is unknown.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { chineseCountryCode } from '../linhan/countries.js';

const CARRIER = 'chessyoung';
const PROVIDER = 'ChessYoung International';
const LOOKUP = 'http://route.chessyoung.com/Home/GetRoute';
const PAGE = 'http://chessyoung.com/wuliu2.html';
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page sends what is typed; one number here, of 4 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?(?:Z|[+-]\d{2}:?\d{2})$/;
const WALL = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,7})?)?$/;
const NOT_FOUND = '找不到该单号信息';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required/i;
// The tracker gives no status codes: rows take the shared wording rules.
const NO_CODES: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const pad = (value: string) => value.padStart(2, '0');

/** A ChessYoung number (棋洋单号), upper case and without spaces. */
export function normalizeChessYoungNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

/**
 * A row's clock and the key that orders the rows. A time written with an offset stays an instant; one written without
 * keeps its wall clock, which the page prints as given.
 */
function clockOf(value: unknown): { clock: Pick<CarrierEvent, 'time' | 'local_time'>; key: number } {
  const written = text(value, 40);
  if (INSTANT.test(written)) {
    const time = new Date(written);
    if (!Number.isNaN(time.getTime())) return { clock: { time: time.toISOString() }, key: time.getTime() };
  }
  const wall = WALL.exec(written);
  if (wall) {
    const [year, month, day, hour, minute, second] = [1, 2, 3, 4, 5, 6].map((index) => Number(wall[index] ?? 0)) as
      [number, number, number, number, number, number];
    const key = Date.UTC(year, month - 1, day, hour, minute, second);
    const check = new Date(key);
    if (check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day
      && check.getUTCHours() === hour && check.getUTCMinutes() === minute && second <= 59) {
      const local = `${wall[1]}-${pad(wall[2]!)}-${pad(wall[3]!)}T${pad(wall[4]!)}:${wall[5]}:${pad(wall[6] ?? '0')}`;
      return { clock: { local_time: local }, key };
    }
  }
  throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
}

/**
 * The reply for one number. Only `code` "400" with the tracker's own not-found message is not found, as the page
 * shows it; any other code or message is an error.
 */
export function parseChessYoungReply(body: string, raw: string): CarrierResult {
  normalizeChessYoungNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  const code = text(payload.code, 8);
  if (code === '400' && text(payload.message, 200).includes(NOT_FOUND)) {
    throw new NotFoundError(CARRIER, `${PROVIDER} has no information for this number`);
  }
  if (code !== '200') throw new SchemaError(CARRIER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(payload.data)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.data.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned too many rows`);

  const read: Array<{ event: CarrierEvent; key: number }> = [];
  const seen = new Set<string>();
  for (const row of payload.data) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
    const description = text(row.detail, 500);
    if (!description) continue;
    const { clock, key } = clockOf(row.createDate);
    const identity = JSON.stringify([key, description]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const worded = classifyWording(description, 'in_transit');
    read.push({ key, event: { ...clock, description,
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) } });
  }
  if (!read.length) throw new NoHistoryError(CARRIER);
  // Newest first; rows of one moment keep the reply's order.
  const events = read.map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => b.key - a.key || a.index - b.index).map((entry) => entry.event);
  const latest = events[0]!;
  const lead = leadingScan(events, NO_CODES);
  const stage = lead?.stage as Stage | undefined;
  // The rows repeat one destination; rows that disagree name none.
  const places = new Set((payload.data as Record<string, unknown>[]).map((row) => text(row.destination, 120)).filter(Boolean));
  const destination = places.size === 1 ? [...places][0]! : '';
  const country = chineseCountryCode(destination);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'wording' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(country ? { destination_country: country } : destination ? { receiver_address: destination } : {}),
    events,
  };
}

/** One lookup: the page's request, then its reply read. Only HTTP 200 is an answer. */
async function readChessYoung(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(`${LOOKUP}?${new URLSearchParams({ QYCode: number })}`, {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', Referer: PAGE, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseChessYoungReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class ChessYoungTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeChessYoungNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readChessYoung(number,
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
  const tracker = new ChessYoungTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeChessYoungNumber(number))),
  };
};
