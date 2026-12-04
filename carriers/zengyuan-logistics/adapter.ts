/**
 * Zengyuan International Logistics's tracking box on zywlchina.cn (`cssnew/orderTrack.js`) posts the typed numbers as
 * JSON `{order_sn}` to `https://zyhy.zygjwlgyl.com/api/hy_order_track.php`, with no cookie or token. The reply is
 * `{error, content, data}`: `error` "T" with one entry per shipment found, or "F" with a message, 没有数据 ("no data")
 * when nothing matches. An entry is `{order, list}`: `order` gives the warehouse entry number (`rucang_no`), the
 * domestic courier number it came in under (`sid`), weight and transport mode (`ysfs`); `list` gives the rows
 * (`content`, `content_en`, `dates` in Unix seconds).
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';

const CARRIER = 'zengyuan-logistics';
const PROVIDER = 'Zengyuan International Logistics';
const LOOKUP = 'https://zyhy.zygjwlgyl.com/api/hy_order_track.php';
const PAGE = 'https://www.zywlchina.cn/';
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The box takes warehouse entry numbers and domestic courier numbers; one here, of 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
const NOT_FOUND = '没有数据';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required/i;
// The page's labels for `ysfs`.
const MODES: Readonly<Record<string, string>> = { 1: '海运', 2: '空运', 3: '铁路', 4: '汽运' };
// The tracker gives no status codes: rows take the shared wording rules.
const NO_CODES: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const sameNumber = (value: unknown) => text(value, 80).toUpperCase().replace(/\s+/gu, '');

/** A Zengyuan warehouse entry or domestic courier number, upper case and without spaces. */
export function normalizeZengyuanNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's instant from its Unix seconds, as the page formats it. */
function timeOf(value: unknown): string {
  const written = text(value, 20);
  const seconds = /^\d{9,11}$/.test(written) ? Number(written) : NaN;
  if (!(seconds > 0)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  return new Date(seconds * 1000).toISOString();
}

/** The entry the reply gives for the number: the one whose warehouse entry or courier number is the number. */
function entryFor(data: unknown[], number: string): { order: Record<string, unknown>; list: unknown[] } {
  if (!data.every((entry) => isRecord(entry) && isRecord(entry.order))) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid shipment`);
  const named = (data as Array<{ order: Record<string, unknown>; list?: unknown }>)
    .filter(({ order }) => sameNumber(order.rucang_no) === number || sameNumber(order.sid) === number);
  if (named.length !== 1) throw new SchemaError(CARRIER, `${PROVIDER} answered with shipments that are not the one asked`);
  const { order, list } = named[0]!;
  if (list != null && !Array.isArray(list)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);
  return { order, list: Array.isArray(list) ? list : [] };
}

/**
 * The reply for one number. Only `error` "F" with the tracker's own 没有数据 is not found, as the page reads it; any
 * other refusal is an error.
 */
export function parseZengyuanReply(body: string, raw: string): CarrierResult {
  const number = normalizeZengyuanNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.error === 'F') {
    if (text(payload.content, 200) === NOT_FOUND) throw new NotFoundError(CARRIER, `${PROVIDER} has no shipment under this number`);
    throw new SchemaError(CARRIER, `${PROVIDER} refused the lookup`);
  }
  if (payload.error !== 'T' || !Array.isArray(payload.data)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (!payload.data.length) throw new NotFoundError(CARRIER, `${PROVIDER} has no shipment under this number`);
  const { order, list } = entryFor(payload.data, number);
  if (list.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned too many rows`);

  const read: Array<{ event: CarrierEvent; key: number }> = [];
  const seen = new Set<string>();
  for (const row of list) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
    const description = text(row.content, 500) || text(row.content_en, 500);
    if (!description) continue;
    const time = timeOf(row.dates);
    const identity = JSON.stringify([time, description]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const english = text(row.content_en, 500);
    const worded = classifyWording(english && english !== description ? `${description} ${english}` : description, 'in_transit');
    read.push({ key: Date.parse(time), event: { time, description,
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) } });
  }
  if (!read.length) throw new NoHistoryError(CARRIER);
  // Newest first; rows of one moment keep the reply's order.
  const events = read.map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => b.key - a.key || a.index - b.index).map((entry) => entry.event);
  const latest = events[0]!;
  const lead = leadingScan(events, NO_CODES);
  const stage = lead?.stage as Stage | undefined;
  const entryNumber = sameNumber(order.rucang_no);
  const weight = Number(text(order.weight, 20));
  const mode = MODES[text(order.ysfs, 4)];
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'wording' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    expected_delivery: null,
    ...(NUMBER.test(entryNumber) ? { canonical_tracking_number: entryNumber } : {}),
    ...(Number.isFinite(weight) && weight > 0 && weight < 1_000_000 ? { weight_kg: weight } : {}),
    ...(mode ? { service_name: mode } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readZengyuan(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(LOOKUP, {
    method: 'POST', signal, body: JSON.stringify({ order_sn: number }),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Origin: 'https://www.zywlchina.cn', Referer: PAGE,
      'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseZengyuanReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class ZengyuanTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeZengyuanNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readZengyuan(number,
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
  const tracker = new ZengyuanTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeZengyuanNumber(number))),
  };
};
