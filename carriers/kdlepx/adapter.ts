/**
 * KDLEPX's Japan line tracker, `track.kdlepx.com/?no=<number>`, asks `GET /api/track/<number>` with no cookie or token.
 * The reply is `{found: false}` for a number it does not hold, or the shipment: `trackingNo`, `currentStage`, the
 * line's six stages in `timeline` (`stage`, `label`, `reached`, `time`, `note`), `delivered`, and once a Japanese carrier
 * takes over, `carrier`, `carrierName`, `deliveryNo` and that carrier's rows in `carrierEvents` (`time`, `status`,
 * `detail`, `location`), oldest first.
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

const CARRIER = 'kdlepx';
const PROVIDER = 'KDLEPX';
const ORIGIN = 'https://track.kdlepx.com';
const MAX_BYTES = 256 * 1024;
const MAX_ROWS = 200;
// The page sends what is typed; one number here, of 4 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})$/;
const WALL = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required/i;
// The Japanese carriers the line hands parcels to, by the names its back office lists.
const DELIVERING: ReadonlyArray<readonly [RegExp, string]> = [
  [/佐川|sagawa/i, 'sagawa'], [/黑猫|黒猫|ヤマト|大和|yamato/i, 'yamato'], [/邮政|郵政|郵便|ゆうパック|japan\s*post/i, 'japan-post'],
  [/西浓|西濃|seino/i, 'seino'], [/福山|fukuyama/i, 'fukuyama'],
];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const pad = (value: string | number) => String(value).padStart(2, '0');

/** A KDLEPX number, upper case and without spaces. */
export function normalizeKdlepxNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

/**
 * A row's clock: an instant when the reply writes an offset, else its wall clock, or nothing when it cannot be read.
 * The line's stages carry the time the back office marked them; the Japanese carrier's rows its own page's clock.
 */
function clockOf(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | undefined {
  const written = text(value, 40);
  if (INSTANT.test(written)) {
    const time = new Date(written);
    return Number.isNaN(time.getTime()) ? undefined : { time: time.toISOString() };
  }
  const wall = WALL.exec(written);
  if (!wall) return undefined;
  const [year, month, day] = [Number(wall[1]), Number(wall[2]), Number(wall[3])];
  const [hour, minute, second] = [Number(wall[4] ?? 0), Number(wall[5] ?? 0), Number(wall[6] ?? 0)];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || second > 59) return undefined;
  const date = `${year}-${pad(month)}-${pad(day)}`;
  return { local_time: wall[4] === undefined ? date : `${date}T${pad(hour)}:${pad(minute)}:${pad(second)}` };
}

const worded = (description: string, fallback: Stage) => {
  const classified = classifyWording(description, fallback);
  return classified.source !== 'none' ? { stage: classified.stage, stage_source: classified.source } : {};
};

/** The line's reached stages, each staged by its key, oldest first. A reached stage with no readable time is a bad reply. */
function stageEvents(timeline: unknown[]): CarrierEvent[] {
  const events: CarrierEvent[] = [];
  for (const item of timeline) {
    if (!isRecord(item) || typeof item.stage !== 'string') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid stage`);
    if (item.reached !== true) continue;
    const label = text(item.label, 120);
    const note = text(item.note, 300);
    const description = [label, note].filter(Boolean).join(' - ');
    const clock = clockOf(item.time);
    if (!clock || !description) throw new SchemaError(CARRIER, `${PROVIDER} returned a reached stage without its time`);
    const code = text(item.stage, 40);
    const mapped = statusMap.stage(code, description);
    events.push({ ...clock, description, provider_code: code,
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' } : worded(description, 'in_transit')) });
  }
  return events;
}

/** The Japanese carrier's rows the line copies, oldest first; a row without a readable day is left out. */
function carrierEvents(rows: unknown[]): CarrierEvent[] {
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid delivery row`);
    const clock = clockOf(row.time);
    const description = [text(row.status, 120), text(row.detail, 300)].filter(Boolean).join(' - ');
    if (!clock || !description) continue;
    const location = text(row.location, 120);
    events.push({ ...clock, description, ...(location ? { location } : {}), ...worded(description, 'in_transit') });
  }
  return events;
}

/** The Japanese carrier that delivers the parcel, with its number when it reads as one. */
function delivering(reply: Record<string, unknown>): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const names = `${text(reply.carrierName, 60)} ${text(reply.carrier, 60)}`;
  const carrier = DELIVERING.find(([pattern]) => pattern.test(names))?.[1];
  if (!carrier) return {};
  const number = text(reply.deliveryNo, 40).toUpperCase().replace(/[\s-]+/gu, '');
  const valid = /^\d{10,14}$/.test(number) || (carrier === 'japan-post' && /^[A-Z]{2}\d{9}JP$/.test(number));
  return { delivery_carrier: carrier, ...(valid ? { delivery_tracking_number: number } : {}) };
}

/**
 * The reply for one number. Only `found: false` is not found. A found reply must name the number; its reached
 * stages and the Japanese carrier's rows become the history, newest first, and `delivered` marks the parcel delivered
 * as the page's banner does.
 */
export function parseKdlepxReply(body: string, raw: string): CarrierResult {
  const number = normalizeKdlepxNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.found !== 'boolean') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (!payload.found) throw new NotFoundError(CARRIER, `${PROVIDER} has no shipment under this number`);
  if (text(payload.trackingNo, 64).toUpperCase().replace(/\s+/gu, '') !== number) {
    throw new SchemaError(CARRIER, `${PROVIDER} answered for another number`);
  }
  if (!Array.isArray(payload.timeline) || (payload.carrierEvents != null && !Array.isArray(payload.carrierEvents))) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid shipment`);
  }
  const rows = Array.isArray(payload.carrierEvents) ? payload.carrierEvents : [];
  if (payload.timeline.length + rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned too many rows`);
  const events = [...stageEvents(payload.timeline), ...carrierEvents(rows)].reverse();
  if (!events.length) throw new NoHistoryError(CARRIER);
  const latest = events[0]!;
  const delivered = payload.delivered === true;
  const lead = delivered ? undefined : leadingScan(events, statusMap);
  const stage = delivered ? 'delivered' : lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: delivered ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...delivering(payload),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readKdlepx(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(`${ORIGIN}/api/track/${encodeURIComponent(number)}`, {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/plain, */*', Referer: `${ORIGIN}/?no=${encodeURIComponent(number)}`,
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseKdlepxReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class KdlepxTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeKdlepxNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readKdlepx(number,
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
  const tracker = new KdlepxTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeKdlepxNumber(number))),
  };
};
