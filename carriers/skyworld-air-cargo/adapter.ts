/**
 * SkyWorld Air Cargo's tracker. The two tracking boxes on its home page, www.skyworldaircargo.com, served over HTTPS
 * only, post `{ awb: '<the air waybill as typed>' }` to the ASP.NET page method `/x.aspx/GetTrackingAWB`, with no
 * key, cookie or CAPTCHA. It answers `{"d": ...}`: for a waybill the cargo system holds, a table of its checkpoints
 * newest first, with the columns CheckPoint, StationCode, StationDate, Flight, FlightDate, Piece, Weight and Comment;
 * for a number it holds nothing under, the web service's exception "Index was out of range". The table does not name
 * the waybill. Its station dates are the stations' wall clocks, written month first on a twelve-hour clock.
 */
import { load } from '../../core/transport/html.js';
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { calendarDay } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { clean } from '../../core/transport/text.js';
import { skyworldStage, statusMap } from './status.js';

const CARRIER = 'skyworld-air-cargo';
const PROVIDER = 'SkyWorld Air Cargo';
const SITE = 'https://www.skyworldaircargo.com';
export const LOOKUP = `${SITE}/x.aspx/GetTrackingAWB`;
// A waybill's table is a few kilobytes.
const MAX_BYTES = 256 * 1024;
const MAX_ROWS = 300;
const COLUMNS = ['CheckPoint', 'StationCode', 'StationDate', 'Flight', 'FlightDate', 'Piece', 'Weight', 'Comment'];
// The service's prefix for an exception, which the page method returns as its answer.
const FAILED = /^Server was unable to process request\./;
// The exception for a waybill the cargo system holds nothing under.
const UNKNOWN = /^Server was unable to process request\. ---> Index was out of range\./;
// "8/30/2013 5:31:00 PM": month, day and year, then a twelve-hour clock.
const DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))? ([AP]M)$/;
// How a departure's comment ends, "1 74.0 K": the pieces and their weight in kilos. The Weight column has no unit.
const LOADED = /\s\d{1,4}\s(\d{1,5}(?:\.\d{1,2})?)\sK$/;
const CHALLENGE = /cf-chl|cf-turnstile|_Incapsula_Resource|<title>\s*(?:Access Denied|Just a moment|Attention Required)/i;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const pad = (value: number) => String(value).padStart(2, '0');

/** An air waybill: a three-digit prefix and an eight-digit serial ending in its first seven digits' remainder by seven. */
export function normalizeSkyworldNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s./-]/g, '') : '';
  if (!/^\d{11}$/.test(number) || !hasMod7CheckDigit(number.slice(3))) {
    throw new InvalidInputError(CARRIER, `${PROVIDER} air waybills are a three-digit prefix and eight digits, the last a check digit`);
  }
  return number;
}

/** The waybill as the home page's example writes it: the prefix, a hyphen and the serial. */
export const printedWaybill = (number: string): string => `${number.slice(0, 3)}-${number.slice(3)}`;

/** A station's wall clock, checked as a real day and time. */
function wallClock(value: string): string {
  const match = DATE.exec(value);
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned a station date it cannot read`);
  const [month = 0, day = 0, year = 0, hour12 = 0, minute = 0, second = 0] = [1, 2, 3, 4, 5, 6].map((index) => Number(match[index] ?? 0));
  const date = calendarDay(year, month, day);
  if (!date || hour12 < 1 || hour12 > 12 || minute > 59 || second > 59) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid station date`);
  const hour = hour12 % 12 + (match[7] === 'PM' ? 12 : 0);
  return `${date}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

/** The page method's answer: the HTML it puts in its dialog, or the service's exception. */
function answerOf(body: string): string {
  let payload: unknown;
  try {
    payload = JSON.parse(body.replace(/^\uFEFF/u, ''));
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.d !== 'string') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  return payload.d.trim();
}

/**
 * The page method's reply for one air waybill: its checkpoints in the table's order, newest first, at their stations'
 * wall clocks, each at its station, staged by its checkpoint's name. The order is kept rather than sorted, since the
 * stations' clocks run in different zones. The weight is the one the newest comment ends with. Flights,
 * pieces and the rest of the comments are not kept.
 */
export function parseSkyworldReply(body: string, raw: string): CarrierResult {
  normalizeSkyworldNumber(raw);
  const answer = answerOf(body);
  if (UNKNOWN.test(answer)) throw new NotFoundError(CARRIER, `${PROVIDER} has no air waybill under this number`);
  if (FAILED.test(answer)) throw new TransportError(CARRIER, `${PROVIDER} tracker failed to answer`);

  const $ = load(answer);
  const table = $('table');
  if (table.length !== 1) throw new SchemaError(CARRIER, `${PROVIDER} returned a reply without its tracking table`);
  const heads = table.find('thead th').toArray().map((cell) => clean($(cell).text(), 40));
  if (JSON.stringify(heads) !== JSON.stringify(COLUMNS)) throw new SchemaError(CARRIER, `${PROVIDER} returned a tracking table it cannot read`);
  const rows = table.find('tbody tr').toArray();
  if (rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned too many checkpoints`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  let weight = 0;
  for (const row of rows) {
    const cells = $(row).children('td').toArray().map((cell) => clean($(cell).text(), 500));
    if (cells.length !== COLUMNS.length) throw new SchemaError(CARRIER, `${PROVIDER} returned a checkpoint it cannot read`);
    const [checkpoint, station, stationDate] = cells as [string, string, string];
    if (!checkpoint || !stationDate) throw new SchemaError(CARRIER, `${PROVIDER} returned a checkpoint without its name or date`);
    weight ||= Number(LOADED.exec(cells.at(-1)!)?.[1] ?? 0);
    const localTime = wallClock(stationDate);
    const location = clean(station, 60);
    const key = JSON.stringify([localTime, checkpoint, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = skyworldStage(checkpoint);
    events.push({ local_time: localTime, description: checkpoint, ...(location && { location }),
      ...(staged && { stage: staged.stage, stage_source: staged.source }) });
  }
  // The table names no waybill, so one without checkpoints says nothing about the number.
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} answered without checkpoints`);
  const newest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' }),
    last_status_text: (lead ?? newest).description!,
    last_update: null,
    last_update_local: newest.local_time!,
    expected_delivery: null,
    ...(weight && { weight_kg: weight }),
    events,
  };
}

interface Options { fetcher?: typeof fetch; userAgent?: string }

/** One lookup as the home page makes it; only HTTP 200 is an answer. */
async function readSkyworld(number: string, options: Options, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, {
    method: 'POST', signal, body: JSON.stringify({ awb: printedWaybill(number) }),
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01', 'Content-Type': 'application/json; charset=utf-8',
      'X-Requested-With': 'XMLHttpRequest', Origin: SITE, Referer: `${SITE}/`, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  const body = decodeText(bytes, 'utf-8');
  if (response.status === 429) {
    throw new RateLimitedError(CARRIER, retryAfterMs(response.headers.get('retry-after'), { dates: false, maxDigits: 6 }));
  }
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    // The page method answers every number; a redirect, a refusal or an error page is a moved or failing tracker.
    throw new TransportError(CARRIER, `${PROVIDER} tracker is unavailable`, { status: response.status });
  }
  return parseSkyworldReply(body, number);
}

/** The tracker: one lookup, and one more when the first fails to reach the site or hangs. */
export class SkyworldTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSkyworldNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readSkyworld(number,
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
  const tracker = new SkyworldTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
