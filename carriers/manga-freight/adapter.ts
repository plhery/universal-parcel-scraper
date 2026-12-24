/**
 * Manga Freight's tracking page, `mangafreight.co.nz/tracking/`, embeds `manga.tsbcentral.co.nz/tracking-embed`, whose
 * script asks `/api/task-events?order=<n>` on the same host. The reply is the list of the delivery task's events,
 * `{id, event, created_at, ...}`, in no set order; a number the firm holds nothing under comes back as `[]`. The script
 * sorts them oldest first, hides the driver's comings and goings, keeps one assignment, and titles each event.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { clean } from '../../core/transport/text.js';

const CARRIER = 'manga-freight';
const PROVIDER = 'Manga Freight';
const LOOKUP = 'https://manga.tsbcentral.co.nz/api/task-events';
const PAGE = 'https://manga.tsbcentral.co.nz/tracking-embed';
// A task's events are a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The numbers the page sends: an internal reference after #, or a number with one of its order or region prefixes.
const NUMBER = /^(?=.*\d)(?:#[A-Z0-9]{1,20}|(?:SO|TSB|AKL|WLG|CHC|MF)[A-Z0-9-]{1,30})$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?(?:Z|[+-]\d{2}:?\d{2})$/;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha/i;
// Events the page leaves out: the driver's position, edits and withdrawn assignments.
const HIDDEN = new Set(['assignee_away', 'assignee_near', 'updated', 'unassign', 'unaccept']);
// The page's title for each event it names, and the stage it tells.
const EVENTS: Readonly<Record<string, readonly [string, Stage]>> = {
  create: ['Shipment Created', 'registered'],
  assign: ['Shipment Assigned to Manga Freight', 'registered'],
  accept: ['Package Picked Up by Driver', 'accepted'],
  transit: ['Shipment in Transit', 'in_transit'],
  in_transit: ['Shipment in Transit', 'in_transit'],
  'in transit': ['Shipment in Transit', 'in_transit'],
  activate: ['Out for Delivery', 'out_for_delivery'],
  near: ['Driver Approaching', 'out_for_delivery'],
  complete: ['Shipment Delivered Successfully', 'delivered'],
  completed: ['Shipment Delivered Successfully', 'delivered'],
  fail: ['Delivery Attempt Unsuccessful', 'failed_attempt'],
  restart: ['Delivery Reattempt Scheduled', 'failed_attempt'],
  cancel: ['Shipment Cancelled', 'exception'],
};
// Every event the page names is staged above; others take the shared wording rules.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Manga Freight number, upper case and without spaces, as the page sends it. */
export function normalizeMangaFreightNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) {
    throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are a # reference or start with SO, TSB, AKL, WLG, CHC or MF`);
  }
  return number;
}

/** An event's time: the instant it states, or its wall clock when it states no offset. */
function eventTime(value: unknown): { at: number; time?: string; local_time?: string } {
  const raw = text(value, 40);
  if (INSTANT.test(raw)) {
    const instant = new Date(raw);
    if (Number.isNaN(instant.getTime())) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid event time`);
    return { at: instant.getTime(), time: instant.toISOString() };
  }
  const match = CLOCK.exec(raw);
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid event time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const at = Date.UTC(year, month - 1, day, hour, minute, second);
  const date = new Date(at);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || second > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid event time`);
  }
  return { at, local_time: `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}` };
}

/** The delivery instructions among the details of a failed attempt, the only event the page shows them under. */
function instructionsOf(event: Record<string, unknown>): string {
  if (event.event !== 'fail') return '';
  const details = isRecord(event.task_details) ? event.task_details : {};
  return isRecord(details.metafields) ? text(details.metafields['instructions:instructions'], 300) : '';
}

/**
 * The reply for one number. An empty list is a number the firm holds nothing under. The events are read as the page
 * reads them: oldest first, without the driver's position, edits or withdrawn assignments, and with only the newest
 * assignment that was not withdrawn after it. Each takes the page's title and the stage it tells; an event the page
 * does not name is titled from its name and staged by the shared wording rules. The page shows the task's delivery
 * instructions under a failed attempt. The driver is not read. A task with no shown event is listed without a history.
 */
export function parseMangaFreightReply(body: string, raw: string): CarrierResult {
  normalizeMangaFreightNumber(raw);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!Array.isArray(payload) || payload.length > MAX_EVENTS || !payload.every(isRecord)) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  }
  if (!payload.length) throw new NotFoundError(CARRIER, `${PROVIDER} has no parcel under this number`);

  const read = payload.map((item, index) => {
    const name = text(item.event, 60);
    if (!name) throw new SchemaError(CARRIER, `${PROVIDER} returned an event without a name`);
    // The assignee is compared, never kept: it only tells which assignment a withdrawal undoes.
    return { index, name, assignee: text(item.assignee, 200), ...eventTime(item.created_at) };
  }).sort((a, b) => a.at - b.at || a.index - b.index);
  // The newest failed attempt that carries them has them as they stand.
  const instructions = payload.map((item, index) => ({ at: read.find((one) => one.index === index)!.at, text: instructionsOf(item) }))
    .filter((item) => item.text).sort((a, b) => b.at - a.at)[0]?.text;
  const withdrawn = new Map<string, number>();
  for (const item of read) if (item.name === 'unassign' || item.name === 'unaccept') withdrawn.set(item.assignee, item.at);
  const assignment = [...read].reverse().find((item) => item.name === 'assign' && !((withdrawn.get(item.assignee) ?? -Infinity) >= item.at));

  const events: CarrierEvent[] = [];
  for (const item of read) {
    if (HIDDEN.has(item.name) || (item.name === 'assign' && item !== assignment)) continue;
    const named = Object.hasOwn(EVENTS, item.name) ? EVENTS[item.name] : undefined;
    const description = named?.[0] ?? (item.name.charAt(0).toUpperCase() + item.name.slice(1).replace(/_/g, ' '));
    const worded = named ? undefined : classifyWording(description, 'in_transit');
    events.push({ ...(item.time ? { time: item.time } : { local_time: item.local_time! }), description, provider_code: item.name,
      ...(named ? { stage: named[1], stage_source: 'carrier_map' }
        : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER, `${PROVIDER} lists the parcel without a history`, { reason: 'listed' });
  events.reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(instructions ? { delivery_note: instructions } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the number. Only HTTP 200 is an answer. */
async function readMangaFreight(number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(`${LOOKUP}?order=${encodeURIComponent(number)}`, {
    signal, headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': userAgentOf(options.userAgent),
      Referer: `${PAGE}?order=${encodeURIComponent(number)}` },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410, 422, 429] });
  if (response.status === 429) {
    throw new RateLimitedError(CARRIER, retryAfterMs(response.headers.get('retry-after'), { dates: false, maxDigits: 6 }));
  }
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    }
    throw new TransportError(CARRIER, `${PROVIDER} tracking lookup is unavailable`, { status: response.status });
  }
  return parseMangaFreightReply(decodeText(bytes, 'utf-8'), number);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class MangaFreightTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeMangaFreightNumber(raw);
    const read = (signal: AbortSignal, timeoutMs: number) => readMangaFreight(number,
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
  const tracker = new MangaFreightTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeMangaFreightNumber(number))),
  };
};
