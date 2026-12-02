/**
 * DPX Express's package tracking page, `www.dpx-express.com/package-tracking.html`, posts
 * `{trackingNos: [<numbers>], ticket: null, randstr: null}` to `/rms/api/track/query` on the same host. The reply,
 * `{success, data}`, lists the parcels found, each with its numbers (`trackingNo`, the agent's `agentMailno`) and its
 * routes (`oprDate`, `city`, `descriptionCn`, `barCode`). A number the firm does not hold leaves `data` empty. When the
 * site wants a Tencent CAPTCHA ticket first, it answers `errMessage` "need_ticket" instead.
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
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';

const CARRIER = 'dpx-express';
const PROVIDER = 'DPX Express';
const LOOKUP_URL = 'https://www.dpx-express.com/rms/api/track/query';
const PAGE = 'https://www.dpx-express.com/package-tracking.html';
// A parcel's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page sends what is typed, up to ten numbers, and joins "XXX-XXXX XXXXX" into "XXX-XXXXXXXXX": taken here as
// one number of 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a "T"; seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?$/;
// The page shows a warehouse code, five digits and a W, as China.
const WAREHOUSE = /^\d{5}W$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// The agents the page names in its wording for a Wildberries parcel handed to them.
const AGENTS: Record<string, string> = { CL: 'CEL', TN: 'TANAIS', ET: 'ETS' };
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');

/** A DPX Express number, upper case and without spaces. */
export function normalizeDpxExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A route's wall clock. The system writes no zone. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid route time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid route time`);
  }
  return `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${match[6] ?? '00'}`;
}

/**
 * The reply for one number. `success` false is the system's own failure, or its CAPTCHA when it asks for a ticket;
 * an empty `data` is a number the firm does not hold. The parcel whose own or agent number is the number asked is
 * read as the page reads it: its routes newest first, each kept on its wall clock with its city and Chinese wording,
 * and staged by the shared wording rules.
 */
export function parseDpxExpressReply(body: string, raw: string): CarrierResult {
  const number = normalizeDpxExpressNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.success !== 'boolean') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (!payload.success) {
    if (payload.errMessage === 'need_ticket') throw new ChallengeError(CARRIER, `${PROVIDER} asked for its CAPTCHA`);
    throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  }
  if (!Array.isArray(payload.data) || payload.data.length > 20) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (!payload.data.length) throw new NotFoundError(CARRIER, `${PROVIDER} has no parcel under this number`);
  const parcel: unknown = (payload.data as unknown[]).find((item) => isRecord(item)
    && [item.trackingNo, item.agentMailno].some((value) => squeeze(text(value, 64)) === number));
  if (!isRecord(parcel)) throw new IndeterminateError(CARRIER, `${PROVIDER} answered for another number`);
  const routes: unknown = parcel.routes ?? [];
  if (!Array.isArray(routes) || routes.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid history`);
  const wildberries = /^WB/.test(text(parcel.agentMailno, 64));
  const agent = text(parcel.agentCode, 20);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const route of routes as unknown[]) {
    if (!isRecord(route)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid route`);
    const local = wallClock(route.oprDate);
    // The page words a Wildberries parcel's hand-over to an agent's warehouse itself.
    const description = wildberries && text(route.barCode, 20) === 'W604'
      ? `已签收国际物流仓库${AGENTS[agent] ?? agent}` : text(route.descriptionCn, 500);
    const city = text(route.city, 120);
    const location = WAREHOUSE.test(city) ? '' : city;
    if (!description) continue;
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER);
  // The page lists routes as they come; a list that comes oldest first is turned around.
  if (events.length > 1 && events[0]!.local_time! < events.at(-1)!.local_time!) events.reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readDpxExpress(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP_URL, {
    method: 'POST', signal, body: JSON.stringify({ trackingNos: [number], ticket: null, randstr: null }),
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/json; charset=UTF-8',
      'User-Agent': userAgentOf(options.userAgent), Referer: PAGE },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseDpxExpressReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class DpxExpressTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeDpxExpressNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readDpxExpress(number,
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
  const tracker = new DpxExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeDpxExpressNumber(number))),
  };
};
