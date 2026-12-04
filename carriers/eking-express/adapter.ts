/**
 * EKING Express's tracker, `track.ekingex.com`, asks `GET ./api.php?numbers=<numbers>` with no cookie or token. The
 * reply is `{shipments: {<number>: shipment | null}}`: `null` for a number EKING does not hold, else the shipment's
 * status key, its step on the page's five-step bar (`stage`, 0 to 4) and its `events`, newest first, each a status
 * `key`, an `iso` time, a `detail` (the Korean customs wording on customs rows), a `publicNote`, the `timeZone` the time
 * is written in (or the `source` that implies it) and delivery photos.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { isoTime } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import statuses from './statuses.json' with { type: 'json' };
import { statusMap } from './status.js';

const CARRIER = 'eking-express';
const PROVIDER = 'EKING Express';
const ORIGIN = 'https://track.ekingex.com';
const MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 200;
// The page takes 5 to 40 letters and digits; a waybill number here also has a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,40}$/;
const ISO = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
// The zones the page writes a row's clock in: the China leg on Beijing time, customs and the Korean stages on Korea time.
const ZONES = new Set(['Asia/Shanghai', 'Asia/Seoul']);
const KOREAN_SOURCES = new Set(['customs', 'legacy', 'mobile']);
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required/i;
// The page's English label for each status key.
const LABELS: ReadonlyMap<string, string> = new Map(statuses.entries.map((entry) => [entry.code, entry.wording]));

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An EKING waybill number, upper case and without spaces, as the page sends it. */
export function normalizeEkingExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} waybill numbers are 5 to 40 letters and digits`);
  return number;
}

/**
 * A row's time: an instant when it carries an offset, else its wall clock read in the zone the row names, or the one
 * its source implies as the page does. Any other zone or form is a bad reply.
 */
function rowTime(row: Record<string, unknown>): string {
  const written = text(row.iso, 40);
  const zone = text(row.timeZone, 40) || (KOREAN_SOURCES.has(text(row.source, 20)) ? 'Asia/Seoul' : 'Asia/Shanghai');
  const parsed = ISO.test(written) && ZONES.has(zone) ? isoTime(written, zone) : null;
  if (!parsed) throw new SchemaError(CARRIER, `${PROVIDER} returned a row with an unreadable time`);
  return parsed.iso;
}

/** One row: the page's label for its key, then the customs wording and the public note it shows beneath. */
function rowEvent(row: unknown): CarrierEvent {
  if (!isRecord(row) || typeof row.key !== 'string' || !row.key) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
  const key = clean(row.key, 40);
  const label = LABELS.get(key) ?? (/^customs/.test(key) ? LABELS.get('customsUpdate')! : '');
  const description = [label, text(row.detail, 200), text(row.publicNote, 300)].filter(Boolean).join(' - ') || key;
  const mapped = statusMap.stage(key, description);
  const worded = mapped ? undefined : classifyWording(description, 'in_transit');
  return {
    time: rowTime(row), description, provider_code: key,
    ...(mapped ? { stage: mapped, stage_source: 'carrier_map' } : worded!.source !== 'none' ? { stage: worded!.stage, stage_source: worded!.source } : {}),
  };
}

/**
 * The reply for one number. Only `null` under the number asked is not found; a reply without that number is a bad
 * one. The shipment's status key gives its stage as the page's banner does, else its newest staged row.
 */
export function parseEkingExpressReply(body: string, raw: string): CarrierResult {
  const number = normalizeEkingExpressNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || !isRecord(payload.shipments) || !Object.hasOwn(payload.shipments, number)) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply without the number asked`);
  }
  const shipment = payload.shipments[number];
  if (shipment === null) throw new NotFoundError(CARRIER, `${PROVIDER} has no tracking record for this number`);
  if (!isRecord(shipment)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid shipment`);
  const rows = shipment.events ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);
  const events = rows.map(rowEvent).sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the waybill without a tracking row`, { reason: 'listed' });
  const latest = events[0]!;
  const key = text(shipment.status, 40);
  const banner = key ? statusMap.stage(key, '') : undefined;
  const lead = banner ? undefined : leadingScan(events, statusMap);
  const stage = (banner ?? lead?.stage) as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: banner ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: (key && LABELS.get(key)) || latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readEkingExpress(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(`${ORIGIN}/api.php?numbers=${encodeURIComponent(number)}`, {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/plain, */*', Referer: `${ORIGIN}/`, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseEkingExpressReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class EkingExpressTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeEkingExpressNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readEkingExpress(number,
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
  const tracker = new EkingExpressTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeEkingExpressNumber(number))),
  };
};
