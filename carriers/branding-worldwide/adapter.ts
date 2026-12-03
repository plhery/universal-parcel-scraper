/**
 * Branding Worldwide's tracking page, `brandingworldwide.com.au/track.html?key=<numbers>`, is rendered by the server
 * with one entry per number searched in its script's `resArray`: `msg` "0" for a number it does not hold, or "1" with
 * the booking reference (`selfnumber`), and `trackInfo`, the scans as base64 of URI-encoded JSON, each with
 * `datetime`, `status` and `location`. The page decodes them, sorts them newest first and shows the three columns.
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

const CARRIER = 'branding-worldwide';
const PROVIDER = 'Branding Worldwide';
const PAGE = 'https://brandingworldwide.com.au/track.html';
const MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
// The page splits its text box into numbers; one number here, of 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
const ENTRIES = /\bvar\s+resArray\s*=\s*(\[[\s\S]*?\]);\s*(?:\n|$)/;
// A scan time without a zone, as the page's date parser takes it on the browser's clock: kept as a wall clock.
const WALL = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;
// A scan time that states its offset.
const STATED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|sucuri|captcha/i;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: string) => value.padStart(2, '0');

/** A Branding Worldwide number, upper case and without spaces. */
export function normalizeBrandingWorldwideNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A scan's time: an instant when it states its offset, or else its wall clock. */
function scanClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  const raw = text(value, 40);
  if (STATED.test(raw) && Number.isFinite(Date.parse(raw))) return { time: raw };
  const match = WALL.exec(raw);
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid scan time`);
  const [, year, month, day, hour, minute, second = '00'] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)
    || date.getUTCHours() !== Number(hour) || date.getUTCMinutes() !== Number(minute) || Number(second) > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid scan time`);
  }
  return { local_time: `${year}-${pad(month!)}-${pad(day!)}T${pad(hour!)}:${minute}:${pad(second)}` };
}

/** The scans an entry carries, decoded as the page decodes them: base64, then URI-encoded JSON. */
function decodeScans(value: unknown): unknown[] {
  if (typeof value !== 'string' || !value || value.length > MAX_BYTES || !/^[A-Za-z0-9+/=\s]+$/.test(value)) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned invalid scans`);
  }
  let scans: unknown;
  try {
    scans = JSON.parse(decodeURIComponent(atob(value.replace(/\s+/gu, ''))));
  } catch (cause) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned invalid scans`, { cause });
  }
  if (!Array.isArray(scans) || scans.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid scans`);
  return scans;
}

/**
 * The page for one number. Its entry with `msg` "0" is a number the firm does not hold; any other `msg` but "1" is not
 * read as not found. Each scan keeps its status, its place and its time, a wall clock unless it states an offset.
 */
export function parseBrandingWorldwidePage(html: string, raw: string): CarrierResult {
  const number = normalizeBrandingWorldwideNumber(raw);
  const match = ENTRIES.exec(html);
  if (!match) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a page without its results`);
  }
  let entries: unknown;
  try {
    entries = JSON.parse(match[1]!);
  } catch (cause) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned invalid results`, { cause });
  }
  if (!Array.isArray(entries) || !entries.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid results`);
  // The entry for the number: the page lists one per number searched, under its booking reference.
  const named = entries.filter((entry) => text(entry.selfnumber, 64).toUpperCase().replace(/\s+/gu, '') === number);
  if (named.length !== 1) throw new SchemaError(CARRIER, `${PROVIDER} returned no result for the number`);
  const entry = named[0]!;
  if (entry.msg === '0') throw new NotFoundError(CARRIER, `${PROVIDER} has no shipment under this number`);
  if (entry.msg !== '1') throw new SchemaError(CARRIER, `${PROVIDER} refused the lookup`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of decodeScans(entry.trackInfo)) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid scan`);
    const clock = scanClock(row.datetime);
    const description = text(row.status, 500);
    const location = text(row.location, 160);
    if (!description) continue;
    const key = JSON.stringify([clock, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...clock, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER);
  // Newest first, as the page sorts them; a wall clock and an instant are compared by what they read.
  const order = (event: CarrierEvent) => event.local_time ?? event.time!;
  events.sort((a, b) => order(b).localeCompare(order(a)));
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}

/** One lookup: the page for the number, then its results read for it. Only HTTP 200 is an answer. */
async function readBrandingWorldwide(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(`${PAGE}?key=${encodeURIComponent(number)}`, {
    signal, headers: { Accept: 'text/html,application/xhtml+xml', 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410, 500, 502, 503] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking page is unavailable`, { status: response.status });
  }
  return parseBrandingWorldwidePage(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class BrandingWorldwideTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeBrandingWorldwideNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readBrandingWorldwide(number,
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
  const tracker = new BrandingWorldwideTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeBrandingWorldwideNumber(number))),
  };
};
