/**
 * Chengyun International's (成运国际) tracking page, `user.szcyex.com/trackInfo`, asks its customer portal's open
 * lookup, `user/api/open/getTrackInfo?number=<n>`, which takes a waybill, forwarding or FBA number. The reply lists one
 * entry per number, `{type, numberNo, trackNumber, inDepotCostQuoteChannelName, countryEn, newMsg, activities}`, whose
 * rows are `{trackTime, content}`. A number it holds nothing under comes back as an entry of type 0 with no rows.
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

const CARRIER = 'szcyex';
const PROVIDER = 'Chengyun International';
const LOOKUP = 'https://user.szcyex.com/user/api/open/getTrackInfo';
const PAGE = 'https://user.szcyex.com/trackInfo';
// A parcel's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ENTRIES = 20;
const MAX_ROWS = 300;
// The page sends what is typed, one number per line. Taken here as one number of 5 to 40 letters, digits and hyphens
// with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a "T", seconds optional; or a day alone.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?)?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: string) => value.padStart(2, '0');
const compact = (value: unknown) => text(value, 64).toUpperCase().replace(/\s+/gu, '');

/** A Chengyun International number, upper case and without spaces. */
export function normalizeSzcyexNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock, or its day when the row gives no time. The portal writes no zone. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day] = match.slice(1, 4).map(Number) as [number, number, number];
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  }
  const dayText = `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}`;
  return match[4] === undefined ? dayText : `${dayText}T${pad(match[4])}:${match[5]}:${match[6] ?? '00'}`;
}

/**
 * The reply for one number. An entry of type 0 with no row is a number the portal holds nothing under; a reply without
 * an entry for the number asked is refused. The entry's rows are read as the page reads them, each on its wall clock
 * with its text, newest first, and staged by the shared wording rules, with its service, destination and forwarding
 * number. An entry with no row yet is listed without a history.
 */
export function parseSzcyexReply(body: string, raw: string): CarrierResult {
  const number = normalizeSzcyexNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 200) throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  if (!Array.isArray(payload.data) || !payload.data.length || payload.data.length > MAX_ENTRIES || !payload.data.every(isRecord)) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  }
  const entry = payload.data.find((item) => compact(item.numberNo) === number || compact(item.trackNumber) === number);
  if (!entry) throw new SchemaError(CARRIER, `${PROVIDER} answered for another number`);
  const { type, activities } = entry;
  if (typeof type !== 'number' || (activities !== null && activities !== undefined && (!Array.isArray(activities) || activities.length > MAX_ROWS))) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid entry`);
  }
  const rows = (activities ?? []) as unknown[];
  if (type === 0 && !rows.length) throw new NotFoundError(CARRIER, `${PROVIDER} has no parcel under this number`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
    const local = wallClock(row.trackTime);
    const description = text(row.content, 500);
    if (!description) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the parcel without a history`, { reason: 'listed' });
  // The page shows the rows in the order they come; a list that comes oldest first is turned around.
  if (events.length > 1 && events[0]!.local_time! < events.at(-1)!.local_time!) events.reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  const service = text(entry.inDepotCostQuoteChannelName, 80);
  const country = countryCode(text(entry.countryEn, 60));
  const countryName = text(entry.countryEn, 60) || text(entry.countryCn, 60);
  const forwarded = compact(entry.trackNumber);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    ...(country ? { destination_country: country } : countryName ? { destination_country_name: countryName } : {}),
    ...(forwarded && forwarded !== number && /^[A-Z0-9]{4,40}$/.test(forwarded) ? { delivery_tracking_number: forwarded } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readSzcyex(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(`${LOOKUP}?${new URLSearchParams({ number })}`, {
    signal, headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': userAgentOf(options.userAgent), Referer: PAGE },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseSzcyexReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class SzcyexTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeSzcyexNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readSzcyex(number,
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
  const tracker = new SzcyexTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeSzcyexNumber(number))),
  };
};
