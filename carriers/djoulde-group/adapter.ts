/**
 * Djoulde Group's tracking page, `www.trackingdjouldegroup.com/track?q=<number>`, reads its Supabase project through
 * public functions with the project's anon key. `get_public_tracking_info` gives the parcel's number, current status,
 * the instant it was registered, its direction (Canada to Guinea or back) and its estimated delivery date;
 * `get_public_status_history` gives its status changes, each `new_status` and `changed_at`. A number the project holds
 * no parcel under comes back from the first as an empty list, which the page shows as not found.
 */
import { DateTime } from 'luxon';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { isDayAhead } from '../../core/result/window.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { calendarDay, explicitOffsetTime } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { retryAfterMs } from '../../core/transport/retryAfter.js';
import { clean } from '../../core/transport/text.js';
import { djouldeNumber } from './number.js';
import { djouldeStage } from './status.js';

const CARRIER = 'djoulde-group';
const PROVIDER = 'Djoulde Group';
export const PAGE = 'https://www.trackingdjouldegroup.com/track';
export const PROJECT = 'https://qfaylipfqfixrugdgkcx.supabase.co';
// The project's public anon key, the same for every visitor of the tracking page, which ships it in its script.
export const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFmYXlsaXBmcWZpeHJ1Z2Rna2N4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjgwODkwMjAsImV4cCI6MjA4MzY2NTAyMH0.c6PGnv3gy0n7geZaE1tSFQA9KpDb60kSdQ3A67sMm8M'; // gitleaks:allow
const MAX_BYTES = 256 * 1024;
const MAX_ROWS = 200;
// The statuses the page lists are words; a stored one is read as written, within this length.
const STATUS = /^[\p{L}][\p{L} '’-]{1,60}$/u;
const CANCELLED = 'Annulé';
const CREATED = 'Créé';
const DESTINATION: Readonly<Record<string, string>> = { canada_to_guinea: 'GN', guinea_to_canada: 'CA' };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function status(value: unknown): string {
  const label = typeof value === 'string' ? clean(value, 80) : '';
  if (!STATUS.test(label)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid status`);
  return label;
}

/** An instant the project writes with its offset. */
function instant(value: unknown): string {
  const written = explicitOffsetTime(value);
  if (!written) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid time`);
  return written.iso;
}

/** A calendar date, `2026-11-28`, as the project keeps the estimated delivery date. */
function day(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!match || !calendarDay(Number(match[1]), Number(match[2]), Number(match[3]))) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid date`);
  }
  return value as string;
}

function change(label: string, time: string): CarrierEvent {
  const stage = djouldeStage(label);
  return { time, description: label, provider_code: label, ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
}

/**
 * The parcel the project holds for the number asked, from the two replies the page reads. An empty first reply is a
 * number the project does not hold. The history is read as the page reads it: each change at its instant, newest
 * first, and the registration added at the parcel's creation instant when no change records it.
 */
export function parseDjouldeReplies(info: unknown, history: unknown, raw: string): CarrierResult {
  const number = djouldeNumber(raw);
  const rows = Array.isArray(info) ? info : isRecord(info) ? [info] : null;
  if (!rows) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (!rows.length) throw new NotFoundError(CARRIER, `${PROVIDER} has no parcel under this number`);
  if (rows.length > 1) throw new SchemaError(CARRIER, `${PROVIDER} returned more than one parcel for the number`);
  const parcel: unknown = rows[0];
  if (!isRecord(parcel)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid parcel`);
  if (typeof parcel.tracking_number !== 'string' || parcel.tracking_number.trim().toUpperCase() !== number) {
    throw new SchemaError(CARRIER, `${PROVIDER} answered for another number`);
  }
  const current = status(parcel.status);
  const registered = instant(parcel.created_at);
  if (!Array.isArray(history) || history.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid history`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of history as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid history row`);
    const event = change(status(row.new_status), instant(row.changed_at));
    const key = `${event.time} ${event.provider_code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  if (!events.some((event) => event.provider_code === CREATED)) events.push(change(CREATED, registered));
  events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));

  const stage = djouldeStage(current);
  const expected = day(parcel.estimated_delivery_date);
  const destination = typeof parcel.direction === 'string' ? DESTINATION[parcel.direction] : undefined;
  // The project keeps the estimate once it has passed: compared with the changes' days on the clock of the parcel's end.
  const localDay = ({ time }: CarrierEvent) => DateTime.fromMillis(Date.parse(time!), { zone: destination === 'CA' ? 'America/Toronto' : 'UTC' }).toISODate();
  const settled = stage === 'delivered' || stage === 'ready_for_pickup' || current === CANCELLED;
  const ahead = expected && !settled && isDayAhead(expected, events, localDay);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: current,
    last_status_text: current,
    last_update: events[0]!.time!,
    expected_delivery: ahead ? expected : null,
    ...(destination ? { destination_country: destination } : {}),
    events,
  };
}

/** One of the page's public functions, asked for the number. Only HTTP 200 is an answer. */
async function call(name: string, number: string, options: { fetcher?: typeof fetch; userAgent?: string }, signal: AbortSignal,
  timeoutMs: number): Promise<unknown> {
  const { response, bytes } = await fetchBounded(`${PROJECT}/rest/v1/rpc/${name}`, {
    method: 'POST', signal, body: JSON.stringify({ p_tracking_number: number }),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}`,
      Origin: new URL(PAGE).origin, Referer: `${PAGE}?q=${encodeURIComponent(number)}`, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: CARRIER, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 429, 500, 502, 503, 504] });
  signal.throwIfAborted();
  if (response.status === 429) throw new RateLimitedError(CARRIER, retryAfterMs(response.headers.get('retry-after')));
  if (response.status === 403 && response.headers.get('cf-mitigated') === 'challenge') {
    throw new ChallengeError(CARRIER, `${PROVIDER} asked for a verification`, { status: 403 });
  }
  // A refused key or a function the project no longer has is a tracker out of service, never an absent parcel.
  if (response.status !== 200) throw new TransportError(CARRIER, `${PROVIDER} tracking is unavailable`, { status: response.status });
  try {
    return JSON.parse(decodeText(bytes, 'utf-8'));
  } catch {
    throw new SchemaError(CARRIER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/** The tracker: the page's two lookups, and both once more when they fail to reach the project or hang. */
export class DjouldeTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = djouldeNumber(raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const started = Date.now();
      const info = await call('get_public_tracking_info', number, this.options, signal, timeoutMs);
      // A number the project does not hold needs no history.
      if (Array.isArray(info) && !info.length) return parseDjouldeReplies(info, [], number);
      const history = await call('get_public_status_history', number, this.options, signal, timeoutMs - (Date.now() - started));
      return parseDjouldeReplies(info, history, number);
    };
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new DjouldeTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => djouldeNumber(number))),
  };
};
