/**
 * ICC Courier's tracking page, `icccourier.gr/voucher/search?voucher=<number>`, asks
 * `GET /api/voucher/search?voucher=<number>` for each number, upper case, with no cookie or token. A voucher comes back
 * as its checkpoints in `rows` (`datetime`, `description`, `descriptionId`, `checkpoint`, `receiverName`, `comments`),
 * oldest first, with `provider` (the courier that carries it: `icc`, or after a hand-off `acs`, `elta` or `kronos`),
 * `parcelCount`, `representativeId` and `summary`. An order number comes back with its vouchers in `orderGroups`. A
 * number it does not know is HTTP 404 `{"message":"Voucher not found"}`.
 */
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap } from './status.js';

const CARRIER = 'icc-courier-gr';
const PROVIDER = 'ICC Courier';
const ORIGIN = 'https://icccourier.gr';
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page upper-cases each number it sends; one number here, of 4 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
// The page splits `datetime` at its space into the day and the time.
const DAY_FIRST = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;
const YEAR_FIRST = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const NOT_FOUND = /^\s*\{\s*"message"\s*:\s*"Voucher not found"\s*\}\s*$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required|captcha/i;
// The couriers the page names by `provider`, by catalog id; `icc` carries the parcel itself.
const DELIVERING: Readonly<Record<string, string>> = { acs: 'acs-courier', elta: 'elta', kronos: 'kronos-express' };
// The page hides the time of an ICC row with this description id.
const DAY_ONLY = '4';
const pad = (value: number) => String(value).padStart(2, '0');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');

/** An ICC Courier voucher or order number, upper case and without spaces. */
export function normalizeIccCourierNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock on Athens' time, as the page shows it, without an offset; with `dayOnly`, the day alone. */
function clockOf(value: unknown, dayOnly: boolean): string | undefined {
  const [dayPart = '', timePart, ...rest] = text(value, 40).split(' ');
  if (rest.length) return undefined;
  const ymd = YEAR_FIRST.exec(dayPart);
  const dmy = ymd ? null : DAY_FIRST.exec(dayPart);
  if (!ymd && !dmy) return undefined;
  const [year, month, day] = ymd ? [Number(ymd[1]), Number(ymd[2]), Number(ymd[3])] : [Number(dmy![3]), Number(dmy![2]), Number(dmy![1])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (year < 2000 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return undefined;
  const date = `${year}-${pad(month)}-${pad(day)}`;
  if (timePart === undefined || dayOnly) return date;
  const time = TIME.exec(timePart);
  if (!time || Number(time[1]) > 23 || Number(time[2]) > 59 || Number(time[3] ?? 0) > 59) return undefined;
  return `${date}T${pad(Number(time[1]))}:${time[2]}:${time[3] ?? '00'}`;
}

/**
 * A voucher's rows, newest first. Each keeps its description, staged by its id where the page's script names it and
 * otherwise by the shared wording rules, and its checkpoint as the place. The raw row comes beside its scan.
 */
function scansOf(rows: unknown, provider: string): { row: Record<string, unknown>; event: CarrierEvent & { local_time: string } }[] {
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid checkpoints`);
  const seen = new Set<string>();
  return rows.map((row, index) => {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid checkpoint`);
    const code = text(row.descriptionId, 20);
    const description = text(row.description, 300);
    const localTime = clockOf(row.datetime, provider === 'icc' && code === DAY_ONLY);
    if (!localTime || (!description && !code)) throw new SchemaError(CARRIER, `${PROVIDER} returned a checkpoint without its time or status`);
    const location = text(row.checkpoint, 120);
    const mapped = statusMap.stage(code, description);
    const worded = mapped ? undefined : classifyWording(description, 'in_transit');
    const event: CarrierEvent & { local_time: string } = { local_time: localTime, description: description || code,
      ...(code ? { provider_code: code } : {}), ...(location ? { location } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' }
        : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
    return { index, event, row };
  }).filter(({ event }) => {
    const key = JSON.stringify([event.local_time, event.provider_code ?? '', event.description, event.location ?? '']);
    return !seen.has(key) && Boolean(seen.add(key));
  }).sort((a, b) => b.event.local_time.localeCompare(a.event.local_time) || b.index - a.index);
}

/**
 * The voucher a reply is about. A number that is a voucher has its rows at the top; an order number lists its
 * vouchers in `orderGroups`, and only an order of one voucher names a single parcel.
 */
function voucherOf(payload: Record<string, unknown>): Record<string, unknown> {
  const groups = payload.orderGroups;
  if (groups == null || (Array.isArray(groups) && groups.length === 0)) return payload;
  if (!Array.isArray(groups) || !groups.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid order groups`);
  if (groups.length > 1) throw new IndeterminateError(CARRIER, `${PROVIDER} lists several vouchers under this order number`);
  const [group] = groups as Record<string, unknown>[];
  return Array.isArray(payload.rows) && payload.rows.length ? payload : { ...payload, ...group };
}

/**
 * The reply for one number. Only the 404 `Voucher not found` is not found. The rows become the history, newest
 * first, on Athens' wall clock; a voucher handed to ACS, ELTA Courier or Kronos Express names that courier.
 */
export function parseIccCourierReply(body: string): CarrierResult {
  const reply = body.replace(/^\uFEFF/, '').trim();
  if (NOT_FOUND.test(reply)) throw new NotFoundError(CARRIER, `${PROVIDER} has no voucher under this number`);
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || !('rows' in payload || 'orderGroups' in payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  const voucher = voucherOf(payload);
  const provider = text(voucher.provider, 20).toLowerCase();
  if (provider && provider !== 'icc' && !DELIVERING[provider]) throw new SchemaError(CARRIER, `${PROVIDER} named an unknown courier`);
  const scans = scansOf(voucher.rows === undefined ? [] : voucher.rows, provider || 'icc');
  const events = scans.map(({ event }) => event);
  const delivering = DELIVERING[provider];
  if (!events.length) throw new NoHistoryError(CARRIER, undefined, delivering ? { deliveryCarrier: delivering } : undefined);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  // The delivery's row names who took the parcel, and its note says where or how.
  const handover = stage === 'delivered' ? scans.find(({ event }) => event.stage === 'delivered')?.row : undefined;
  const signer = text(handover?.receiverName, 120);
  const note = text(handover?.comments, 300);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    ...(latest.provider_code ? { provider_code: latest.provider_code } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time,
    expected_delivery: null,
    ...(delivering ? { delivery_carrier: delivering } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(note ? { delivery_note: note } : {}),
    events,
  };
}

/** One lookup: the page's request. HTTP 200 is a voucher, 404 the not-found reply; anything else is an error. */
async function readIccCourier(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(`${ORIGIN}/api/voucher/search?voucher=${encodeURIComponent(number)}`, {
    method: 'GET', signal,
    headers: { Accept: 'application/json', Referer: `${ORIGIN}/voucher/search?voucher=${encodeURIComponent(number)}`,
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 422, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (response.status === 429) throw new RateLimitedError(CARRIER);
  if (response.status === 404 && NOT_FOUND.test(body)) return parseIccCourierReply(body);
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseIccCourierReply(body);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class IccCourierTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeIccCourierNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readIccCourier(number,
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
  const tracker = new IccCourierTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
