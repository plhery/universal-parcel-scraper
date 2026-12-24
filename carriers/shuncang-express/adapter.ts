/**
 * Shuncang Express's public tracker, the `#/track` page of its logistics system at `120.79.98.64:8888`, sends the typed
 * numbers as `GET /prod-api/order/track/html/getTrackByTrackNoNumberList?waybillStr=<numbers>&secretkey=<key>`, with no
 * cookie or login. The key is the page's port encrypted with AES-256-CBC under a key and IV the page ships to every
 * visitor. The reply is `{msg, code, data}`: `code` 200 with one record per number asked, each with its own `code`, 200
 * when found and 0 when not. A found record names the number (`searchNumber`), its waybill, reference and transfer
 * numbers, `destination`, and its rows in `trackInfoList` (`info`, `location`, `trackDateUtc8`).
 */
import { createCipheriv } from 'node:crypto';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { isoTime } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';

const CARRIER = 'shuncang-express';
const PROVIDER = 'Shuncang Express';
const ORIGIN = 'http://120.79.98.64:8888';
const LOOKUP = `${ORIGIN}/prod-api/order/track/html/getTrackByTrackNoNumberList`;
const PAGE = `${ORIGIN}/`;
// The page encrypts its own port with this key and IV, shipped in its script to every visitor.
const PAGE_KEY = 'n8dO/MiByC/x+VwQScakZqpOiTm8t873oPOjEFJh/k4='; // gitleaks:allow
const PAGE_IV = 'lXE7kVMGCrWRVEw2IMV7lA=='; // gitleaks:allow
const PORT = '8888';
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page splits its box on commas and line breaks; one number here, of 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
const CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/;
// Every row time is named for UTC+8, the clock of the firm's system in Shenzhen.
const ZONE = 'UTC+8';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|Attention Required/i;
// The tracker gives no status codes: rows take the shared wording rules.
const NO_CODES: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
const sameNumber = (value: unknown) => text(value, 80).toUpperCase().replace(/\s+/gu, '');

/** The `secretkey` the page sends: its port, encrypted as its script does. */
export function shuncangSecretKey(port = PORT): string {
  const cipher = createCipheriv('aes-256-cbc', Buffer.from(PAGE_KEY, 'base64'), Buffer.from(PAGE_IV, 'base64'));
  return Buffer.concat([cipher.update(port, 'utf8'), cipher.final()]).toString('base64');
}

/** A Shuncang Express number, upper case and without spaces. */
export function normalizeShuncangNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's instant on the UTC+8 clock its field names, written as the page prints it. */
function timeOf(value: unknown): string {
  const written = text(value, 40);
  const parsed = CLOCK.test(written) ? isoTime(written.replace(' ', 'T'), ZONE) : null;
  if (!parsed?.iso) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  return parsed.iso;
}

/**
 * The reply for one number. Only an accepted query whose record for the number has `code` 0 is not found, as the page
 * lists it under 查询失败. The record must name the number asked.
 */
export function parseShuncangReply(body: string, raw: string): CarrierResult {
  const number = normalizeShuncangNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 200) throw new SchemaError(CARRIER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(payload.data) || !payload.data.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  const named = payload.data.filter((record) => sameNumber(record.searchNumber) === number);
  if (named.length !== 1) throw new SchemaError(CARRIER, `${PROVIDER} answered for numbers that are not the one asked`);
  const record = named[0]!;
  if (record.code === 0) throw new NotFoundError(CARRIER, `${PROVIDER} has no shipment under this number`);
  if (record.code !== 200) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid record`);
  if (record.trackInfoList != null && !Array.isArray(record.trackInfoList)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);
  const rows = Array.isArray(record.trackInfoList) ? record.trackInfoList : [];
  if (rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned too many rows`);

  const read: Array<{ event: CarrierEvent; key: number }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
    const description = text(row.info, 500);
    if (!description) continue;
    const time = timeOf(row.trackDateUtc8);
    const location = text(row.location, 160);
    const identity = JSON.stringify([time, description, location]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const worded = classifyWording(description, 'in_transit');
    read.push({ key: Date.parse(time), event: { time, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) } });
  }
  if (!read.length) throw new NoHistoryError(CARRIER);
  // Newest first; rows of one moment keep the reply's order.
  const events = read.map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => b.key - a.key || a.index - b.index).map((entry) => entry.event);
  const latest = events[0]!;
  const lead = leadingScan(events, NO_CODES);
  const stage = lead?.stage as Stage | undefined;
  const destination = text(record.destination, 8).toUpperCase();
  // The number it goes on under, unless that is the one asked.
  const transfer = sameNumber(record.trackNumber);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'wording' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    expected_delivery: null,
    ...(/^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}),
    ...(NUMBER.test(transfer) && transfer !== number && transfer !== sameNumber(record.waybillNumber) ? { delivery_tracking_number: transfer } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readShuncang(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const url = `${LOOKUP}?${new URLSearchParams({ waybillStr: number, secretkey: shuncangSecretKey() })}`;
  const { response, bytes } = await fetchBounded(url, {
    method: 'GET', signal,
    headers: { Accept: 'application/json, text/plain, */*', Referer: PAGE, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429, 500, 502, 503] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseShuncangReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class ShuncangTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeShuncangNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readShuncang(number,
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
  const tracker = new ShuncangTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeShuncangNumber(number))),
  };
};
