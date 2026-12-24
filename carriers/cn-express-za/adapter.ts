/**
 * CN Express's tracking page, `cnexpressintl.com/service-support/track`, posts `{order_no}` as JSON to
 * `portal.cnexpressintl.com/api/Official_Website/getShipTrail`. Its reply is `{code, msg, data}`: `code` 1 with
 * `data.trailList`, the scans newest first, each with `admin_status`, `content`, `address`, `createtime` and the offset
 * `times` it is on, or `code` 0 with the message 运单不存在 ("the waybill does not exist") for a number it does not hold.
 * `data` names the parcel's `order_no` and the `transfer_no` it went on under; a lookup by the transfer number answers too.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { statusMap } from './status.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';

const CARRIER = 'cn-express-za';
const PROVIDER = 'CN Express';
const LOOKUP = 'https://portal.cnexpressintl.com/api/Official_Website/getShipTrail';
const PAGE = 'https://www.cnexpressintl.com/service-support/track';
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page sends what is typed; its example is CN and thirteen digits. Taken here as 6 to 40 letters and digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// The firm's own number for a parcel, as detection offers it.
const OWN = /^CN\d{12,13}$/;
// The scan time as the page's date library reads it: a date and a time, on the offset its row names.
const WALL = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
// A row's offset, as `GMT+02:00` for a scan in Johannesburg.
const OFFSET = /^GMT\s*([+-])(\d{1,2})(?::?(\d{2}))?$/i;
const NOT_FOUND = /运单不存在|not\s+exist/i;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf/i;
// The address 接口对接 ("API hand-off"), which some rows carry, names how the row reached the tracker, not a place.
const NO_PLACE = /^接口对接$/u;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A CN Express number, upper case and without spaces. */
export function normalizeCnExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** A row's offset; a row that names none is on the page's GMT +08:00. */
function scanOffset(value: unknown): string {
  const zone = text(value, 32);
  if (!zone) return '+08:00';
  const match = OFFSET.exec(zone);
  if (!match || Number(match[2]) > 14 || Number(match[3] ?? 0) > 59) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid scan offset`);
  return `${match[1]}${match[2]!.padStart(2, '0')}:${match[3] ?? '00'}`;
}

/** A scan's time on its row's offset. */
function scanTime(value: unknown, offset: string): string {
  const match = WALL.exec(text(value, 32));
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid scan time`);
  const [, year, month, day, hour, minute, second = '00'] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
  if (date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day) || date.getUTCHours() !== Number(hour)
    || date.getUTCMinutes() !== Number(minute) || Number(second) > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid scan time`);
  }
  return `${year}-${month}-${day}T${hour}:${minute}:${second}${offset}`;
}

/**
 * The reply for one number. `code` 0 with the not-found message is a number the firm does not hold; any other refusal
 * is not read as not found. A known number with no scans has no history. Each scan keeps its status as its
 * description with the detail after it, its place, and its time on the offset its row names. The transfer number is the
 * onward number, without a carrier, since the reply names none; asked by it, the parcel keeps the firm's own number.
 */
export function parseCnExpressReply(body: string, raw: string): CarrierResult {
  const number = normalizeCnExpressNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 1) {
    if (payload.code === 0 && NOT_FOUND.test(text(payload.msg, 200))) throw new NotFoundError(CARRIER, `${PROVIDER} has no parcel under this number`);
    throw new SchemaError(CARRIER, `${PROVIDER} refused the lookup`);
  }
  const data = payload.data;
  if (!isRecord(data) || !Array.isArray(data.trailList) || data.trailList.length > MAX_ROWS) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  }
  // The reply repeats the parcel's order number and the transfer number it went on under; a lookup by either answers.
  // A reply that names neither as the number asked is never this parcel's.
  const [order, transfer] = [data.order_no, data.transfer_no].map((value) => text(value, 64).toUpperCase()) as [string, string];
  const answered = [order, transfer].filter(Boolean);
  if (answered.length && !answered.includes(number)) throw new SchemaError(CARRIER, `${PROVIDER} answered for another number`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of data.trailList) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid scan`);
    const time = scanTime(row.createtime, scanOffset(row.times));
    const status = text(row.admin_status, 200);
    const detail = text(row.content, 500);
    const address = text(row.address, 160);
    const location = NO_PLACE.test(address) ? '' : address;
    const description = status && detail && status !== detail ? `${status}: ${detail}` : status || detail;
    if (!description) continue;
    const key = JSON.stringify([time, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = statusMap.stage(null, description);
    const worded = mapped ? undefined : classifyWording(description, 'in_transit');
    events.push({ time, description, ...(location ? { location } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' }
        : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER);
  events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    ...(stage === 'delivered' ? { delivered_at: lead!.time! } : {}),
    ...(OWN.test(order) && order !== number ? { canonical_tracking_number: order } : {}),
    ...(NUMBER.test(transfer) && transfer !== number && transfer !== order ? { delivery_tracking_number: transfer } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readCnExpress(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, {
    method: 'POST', signal, body: JSON.stringify({ order_no: number }),
    headers: { Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', Origin: 'https://www.cnexpressintl.com',
      Referer: PAGE, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410, 500, 502, 503] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseCnExpressReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class CnExpressTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeCnExpressNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readCnExpress(number,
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
  const tracker = new CnExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeCnExpressNumber(number))),
  };
};
