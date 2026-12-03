/**
 * Qianxiang Box's public portal, `track.qxbox.com/shipment-status`, posts the typed waybills as JSON
 * `{waybillNos: [...]}` to `track.qxbox.com/api/express/tracking/batch-query`, with no cookie or token. The reply is
 * `{code, message, data}`: `code` 200 (or 0) with one record per waybill found, an empty `data` when none matches. A
 * record gives `waybillNo`, `displayStatus`, `destination` as a country code and its rows in `records`
 * (`recordType`, `eventTime`, `description`, `location`).
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { statusMap } from './status.js';

const CARRIER = 'qianxiang-box';
const PROVIDER = 'Qianxiang Box';
const LOOKUP = 'https://track.qxbox.com/api/express/tracking/batch-query';
const PAGE = 'https://track.qxbox.com/shipment-status';
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page sends each typed line; one number here, of 4 to 60 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,60}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})$/;
const WALL = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?)?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required/i;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const sameNumber = (value: unknown) => text(value, 80).toUpperCase().replace(/\s+/gu, '');

/** A Qianxiang Box waybill, upper case and without spaces. */
export function normalizeQianxiangBoxNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} waybills are 4 to 60 letters, digits and hyphens`);
  return number;
}

/**
 * A row's day as the page shows it, and the key that orders the rows. The page prints only the day of `eventTime`:
 * an instant with an offset stays one, a clock without an offset keeps its day alone, as the page draws it.
 */
function clockOf(value: unknown): { clock: Pick<CarrierEvent, 'time' | 'local_time'>; key: number } {
  const written = text(value, 40);
  if (INSTANT.test(written)) {
    const time = new Date(written);
    if (!Number.isNaN(time.getTime())) return { clock: { time: time.toISOString() }, key: time.getTime() };
  }
  const wall = WALL.exec(written);
  if (wall) {
    const [year, month, day] = [Number(wall[1]), Number(wall[2]), Number(wall[3])];
    const [hour, minute, second] = [Number(wall[4] ?? 0), Number(wall[5] ?? 0), Number(wall[6] ?? 0)];
    const key = Date.UTC(year, month - 1, day, hour, minute, second);
    const check = new Date(key);
    if (check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day
      && check.getUTCHours() === hour && check.getUTCMinutes() === minute && second <= 59) {
      return { clock: { local_time: `${wall[1]}-${wall[2]}-${wall[3]}` }, key };
    }
  }
  throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
}

/** The record the reply gives for the number: the one whose `waybillNo` is the number. */
function recordFor(data: unknown[], number: string): Record<string, unknown> {
  if (!data.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid waybill`);
  const named = data.filter((record) => sameNumber(record.waybillNo) === number);
  if (named.length !== 1) throw new SchemaError(CARRIER, `${PROVIDER} answered with waybills that are not the one asked`);
  return named[0]!;
}

/**
 * The reply for one number. Only an accepted query with an empty `data` is not found, as the page reads it. Each row
 * is staged by its type, the label the page colours it by, and otherwise by the shared wording rules.
 */
export function parseQianxiangBoxReply(body: string, raw: string): CarrierResult {
  const number = normalizeQianxiangBoxNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 200 && payload.code !== 0) throw new SchemaError(CARRIER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(payload.data)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (!payload.data.length) throw new NotFoundError(CARRIER, `${PROVIDER} has no waybill under this number`);
  const record = recordFor(payload.data, number);
  if (record.records != null && !Array.isArray(record.records)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);
  const rows = Array.isArray(record.records) ? record.records : [];
  if (rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned too many rows`);

  const read: Array<{ event: CarrierEvent; key: number }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
    const type = text(row.recordType, 40);
    const detail = text(row.description, 500);
    const description = detail || type;
    if (!description) continue;
    const { clock, key } = clockOf(row.eventTime);
    const location = text(row.location, 160);
    const identity = JSON.stringify([key, type, description, location]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const mapped = statusMap.stage(type || null, description);
    const worded = mapped ? undefined : classifyWording(description, 'in_transit');
    read.push({ key, event: { ...clock, description, ...(type ? { provider_code: type } : {}), ...(location ? { location } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' }
        : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) } });
  }
  if (!read.length) throw new NoHistoryError(CARRIER);
  // Newest first; rows of one moment keep the reply's order.
  const events = read.map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => b.key - a.key || a.index - b.index).map((entry) => entry.event);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const destination = text(record.destination, 8).toUpperCase();
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(/^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readQianxiangBox(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, {
    method: 'POST', signal, body: JSON.stringify({ waybillNos: [number] }),
    headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', Referer: PAGE,
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 422, 429, 500, 502, 503] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseQianxiangBoxReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class QianxiangBoxTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeQianxiangBoxNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readQianxiangBox(number,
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
  const tracker = new QianxiangBoxTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeQianxiangBoxNumber(number))),
  };
};
