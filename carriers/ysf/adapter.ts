/**
 * YSF's (易斯福) tracking page, `www.ysf56.com/track/`, posts the numbers typed to its `/proxy.php` as JSON,
 * `{nos, lan}`. The reply counts the records it returns in `ReturnValue` and lists them in `RecList`, one per number,
 * each `{no, status, cNum, cDes, trackingEventList, deliveryDate, signature}`, whose rows are `{date, details, place}`.
 * A number it holds nothing under comes back as a record with status -1 and no rows.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { countryCode } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';

const CARRIER = 'ysf';
const PROVIDER = 'YSF';
const LOOKUP = 'https://www.ysf56.com/proxy.php';
const PAGE = 'https://www.ysf56.com/track/';
// A parcel's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_RECORDS = 50;
const MAX_ROWS = 300;
// The page takes 6 to 30 letters and digits per number. Taken here with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
// "2026-11-30 14:05:00", or with slashes or a "T", seconds optional; or a day alone.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?)?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// The record's own status, as the page names it: 3 Delivered, 8 Returned. It stages the parcel only when no row does.
const RECORD_STAGES: Readonly<Record<number, Stage>> = { 3: 'delivered', 8: 'returned' };
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: string) => value.padStart(2, '0');
const compact = (value: unknown) => text(value, 64).toUpperCase().replace(/\s+/gu, '');

/** A YSF number, upper case and without spaces. */
export function normalizeYsfNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 6 to 30 letters and digits`);
  return number;
}

/** A row's wall clock, or its day when the row gives no time. The record names no zone. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day] = match.slice(1, 4).map(Number) as [number, number, number];
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  }
  const dayText = `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}`;
  return match[4] === undefined ? dayText : `${dayText}T${pad(match[4])}:${match[5]}:${match[6] ?? '00'}`;
}

/**
 * The reply for one number. A record with status -1 and no row is a number the firm holds nothing under; a reply
 * without the record asked for is refused. Rows are read as the page reads them, newest first, each with its place,
 * and staged by the shared wording rules; the record's own delivered or returned status stages the parcel when no
 * row does. A record with no row yet is listed without a history.
 */
export function parseYsfReply(body: string, raw: string): CarrierResult {
  const number = normalizeYsfNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.ReturnValue !== 'number') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.ReturnValue <= 0) throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  if (!Array.isArray(payload.RecList) || !payload.RecList.length || payload.RecList.length > MAX_RECORDS || !payload.RecList.every(isRecord)) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  }
  const record = payload.RecList.find((entry) => compact(entry.no) === number);
  if (!record) throw new SchemaError(CARRIER, `${PROVIDER} answered for another number`);
  const { status, trackingEventList: rows } = record;
  if (typeof status !== 'number' || !Number.isInteger(status)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid record`);
  if (rows !== undefined && rows !== null && (!Array.isArray(rows) || rows.length > MAX_ROWS)) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid record`);
  }
  const list = (rows ?? []) as unknown[];
  if (status === -1 && !list.length) throw new NotFoundError(CARRIER, `${PROVIDER} has no parcel under this number`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of list) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
    const local = wallClock(row.date);
    const description = text(row.details, 500);
    if (!description) continue;
    const location = text(row.place, 200);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the parcel without a history`, { reason: 'listed' });
  // The page sorts the rows by time, latest first, keeping the order of rows on one time.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = (lead?.stage as Stage | undefined) ?? RECORD_STAGES[status];
  const partner = compact(record.cNum);
  const signedBy = status === 3 ? text(record.signature, 120) : '';
  const country = countryCode(record.cDes);
  // The page's template writes the weight in kilograms.
  const weight = Number(record.fWeight);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(partner && partner !== number && /^[A-Z0-9]{4,40}$/.test(partner) ? { delivery_tracking_number: partner } : {}),
    ...(signedBy ? { signed_by: signedBy } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(Number.isFinite(weight) && weight > 0 ? { weight_kg: weight } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readYsf(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, {
    method: 'POST', signal, body: JSON.stringify({ nos: [number], lan: 0 }),
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest', 'User-Agent': userAgentOf(options.userAgent), Origin: 'https://www.ysf56.com',
      Referer: `${PAGE}?tracking=${encodeURIComponent(number)}` },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseYsfReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class YsfTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeYsfNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readYsf(number,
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
  const tracker = new YsfTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeYsfNumber(number))),
  };
};
