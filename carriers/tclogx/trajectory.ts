/**
 * The waybill trajectory reader of the tracking system Tclogx (唐朝物流) runs, which other firms' tracking pages ask
 * on hosts of their own. The page posts the numbers to `<host>/index/Index/trajectoryOrderDetail` as
 * `order_number[]`. The reply lists one item per waybill found, `{waybill_no, status_name, transport_type,
 * trajectory}`, whose `trajectory` rows `{time, msg}` come newest first. A number the firm does not hold comes back as
 * `{"code":0,"data":[]}`. Each firm is a tenant with its own lookup and page.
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

/** One firm: its carrier id, its name, the lookup it posts to, and the tracking page address the number is appended to. */
export interface TrajectoryTenant {
  readonly carrier: string;
  readonly provider: string;
  readonly lookup: string;
  readonly page: string;
}

// A parcel's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ITEMS = 20;
const MAX_ROWS = 300;
// The page sends what is typed, split on commas. Taken here as one number of 5 to 40 letters, digits and hyphens
// with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a "T"; seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// No firm's own wording has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: string) => value.padStart(2, '0');
const compact = (value: unknown) => text(value, 64).toUpperCase().replace(/\s+/gu, '');

/** A tenant's number, upper case and without spaces. */
export function trajectoryNumber(tenant: TrajectoryTenant, raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(tenant.carrier, `${tenant.provider} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock. The system writes no zone. */
function wallClock(tenant: TrajectoryTenant, value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(tenant.carrier, `${tenant.provider} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(tenant.carrier, `${tenant.provider} returned an invalid row time`);
  }
  return `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${match[6] ?? '00'}`;
}

/**
 * The reply for one number. No item is a number the firm does not hold; an item for another waybill is refused. The
 * waybill's rows are read as the page reads them, each on its wall clock with its text, and staged by the shared
 * wording rules. A waybill with no row yet is listed without a history.
 */
export function parseTrajectoryReply(tenant: TrajectoryTenant, body: string, raw: string): CarrierResult {
  const number = trajectoryNumber(tenant, raw);
  const { carrier, provider } = tenant;
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(carrier, `${provider} answered with a browser check`);
    throw new SchemaError(carrier, `${provider} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(carrier, `${provider} returned an invalid reply`);
  if (payload.code !== 0) throw new IndeterminateError(carrier, `${provider} did not complete the lookup`);
  if (!Array.isArray(payload.data) || payload.data.length > MAX_ITEMS || !payload.data.every(isRecord)) {
    throw new SchemaError(carrier, `${provider} returned an invalid reply`);
  }
  if (!payload.data.length) throw new NotFoundError(carrier, `${provider} has no parcel under this number`);
  const item = payload.data.find((entry) => compact(entry.waybill_no) === number);
  if (!item) throw new SchemaError(carrier, `${provider} answered for another number`);
  if (!Array.isArray(item.trajectory) || item.trajectory.length > MAX_ROWS) {
    throw new SchemaError(carrier, `${provider} returned an invalid waybill`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of item.trajectory as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(carrier, `${provider} returned an invalid row`);
    const local = wallClock(tenant, row.time);
    const description = text(row.msg, 500);
    if (!description) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(carrier, `${provider} lists the waybill without a history`, { reason: 'listed' });
  // The page shows the first row as the latest; a list that comes oldest first is turned around.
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
async function readTrajectory(tenant: TrajectoryTenant, number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { carrier, provider } = tenant;
  const { response, bytes } = await fetchBounded(tenant.lookup, {
    method: 'POST', signal, body: new URLSearchParams({ 'order_number[]': number }).toString(),
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'User-Agent': userAgentOf(options.userAgent), Origin: new URL(tenant.page).origin, Referer: `${tenant.page}${encodeURIComponent(number)}` },
  }, { provider: carrier, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(carrier, `${provider} answered with a browser check`);
    }
    throw new TransportError(carrier, `${provider} tracking lookup is unavailable`, { status: response.status });
  }
  return parseTrajectoryReply(tenant, decodeText(bytes, 'utf-8'), number);
}

/** A firm's tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class TrajectoryTracker {
  constructor(private readonly tenant: TrajectoryTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = trajectoryNumber(this.tenant, raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readTrajectory(this.tenant, number,
      { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

/** A firm's adapter, with the steps `direct` and `retry`. */
export function trajectoryAdapter(tenant: TrajectoryTenant): AdapterFactory {
  return (environment) => {
    const tracker = new TrajectoryTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => trajectoryNumber(tenant, number))),
    };
  };
}
