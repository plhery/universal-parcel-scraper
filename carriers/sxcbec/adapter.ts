/**
 * SXCBEC's (山西跨境电商物流) tracking page, `www.sxcbec.com/index/index/tracking.html`, posts `code=<n>` to its own
 * `/index/index/tracking`. The reply, `{code, msg, data}`, lists one entry per number asked, `{Code, WaybillNumber,
 * TrackingNumber, Country_code, Status, Detail}`, whose rows are `{Occur_date, track_area, Comment, track_code}`. A
 * number it holds nothing under comes back as an entry with only its `Code` filled.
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

const CARRIER = 'sxcbec';
const PROVIDER = 'SXCBEC';
const LOOKUP = 'https://www.sxcbec.com/index/index/tracking';
const PAGE = 'https://www.sxcbec.com/index/index/tracking.html';
// A parcel's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ENTRIES = 20;
const MAX_ROWS = 300;
// The page sends what is typed. Taken here as one number of 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a "T", seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// The entry's own status code, as the page's table names it: 妥投, 派送中 and 退回发件地. It stages the parcel only
// when no row's wording does.
const ENTRY_STAGES: Readonly<Record<string, Stage>> = { CC: 'delivered', ND: 'out_for_delivery', UE: 'returned' };
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: string) => value.padStart(2, '0');
const compact = (value: unknown) => text(value, 64).toUpperCase().replace(/\s+/gu, '');

/** An SXCBEC number, upper case and without spaces. */
export function normalizeSxcbecNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock. The reply writes no zone, and rows are made in several countries. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  }
  return `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${match[6] ?? '00'}`;
}

/**
 * The reply for one number. An entry with nothing but the number asked is one the firm holds nothing under; a code
 * other than 1, or a reply without the number's entry, is refused. The rows are read as the page reads them, newest
 * first, each with its text and place, and staged by the shared wording rules; the entry's delivered, out-for-delivery
 * or returned code stages the parcel when no row does. The destination country and the tracking number (跟踪号) are
 * kept. An entry with no row yet is listed without a history.
 */
export function parseSxcbecReply(body: string, raw: string): CarrierResult {
  const number = normalizeSxcbecNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 1) throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  const entries = payload.data;
  if (!Array.isArray(entries) || !entries.length || entries.length > MAX_ENTRIES || !entries.every(isRecord)) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  }
  const entry = entries.find((item) => [item.Code, item.WaybillNumber, item.TrackingNumber].some((value) => compact(value) === number));
  if (!entry) throw new SchemaError(CARRIER, `${PROVIDER} answered for another number`);
  const rows = entry.Detail ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid entry`);
  const code = text(entry.Status, 10).toUpperCase();
  if (!rows.length && !code && !compact(entry.WaybillNumber) && !compact(entry.TrackingNumber)) {
    throw new NotFoundError(CARRIER, `${PROVIDER} has no parcel under this number`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
    const local = wallClock(row.Occur_date);
    const description = text(row.Comment, 500);
    if (!description) continue;
    const location = text(row.track_area, 200);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the parcel without a history`, { reason: 'listed' });
  // The page shows the rows in the order they come; a list that comes oldest first is turned around.
  if (events.length > 1 && events[0]!.local_time! < events.at(-1)!.local_time!) events.reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = (lead?.stage as Stage | undefined) ?? ENTRY_STAGES[code];
  const country = countryCode(text(entry.Country_code, 10));
  const tracking = compact(entry.TrackingNumber);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    ...(tracking && tracking !== number && /^[A-Z0-9]{4,40}$/.test(tracking) ? { delivery_tracking_number: tracking } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readSxcbec(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, {
    method: 'POST', signal, body: new URLSearchParams({ code: number }).toString(),
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded',
      'X-Requested-With': 'XMLHttpRequest', 'User-Agent': userAgentOf(options.userAgent), Origin: 'https://www.sxcbec.com', Referer: PAGE },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseSxcbecReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class SxcbecTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSxcbecNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readSxcbec(number,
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
  const tracker = new SxcbecTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeSxcbecNumber(number))),
  };
};
