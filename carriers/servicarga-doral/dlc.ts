/**
 * DevMan Logistics Cargo (DLC) is the casillero system that Miami forwarders run on `<tenant>.logisticscargo.net`.
 * Its public guide search, `/search-guide-status`, asks the tenant's API `GET <api>/searchStatusGuide?guide=<n>`, with
 * no token. The reply, `{status, states}`, lists the guide's states oldest first, each
 * `{status, date, notes, track, carrierName, hide}`; the page leaves out hidden states and shows the rest newest first.
 * An unknown guide leaves `states` empty, or, on the oldest API, answers a bare `{"status":false}`; a failure carries a
 * `code` and a `message`.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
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

/** A forwarder on DLC: its catalog id, its name in messages and its tenant's API. */
export interface DlcTenant {
  carrier: string;
  provider: string;
  /** `https://api-<tenant>.logisticscargo.net`, or the oldest tenants' `https://api-new.logisticscargo.net`. */
  api: string;
}

const API = /^https:\/\/api-[a-z0-9]+\.logisticscargo\.net$/;
// A guide's reply is a few kilobytes.
const MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// Guides are letters and digits, such as a branch code and a serial. Taken here as one number of 5 to 40 letters,
// digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
const TRACK = /^[A-Z0-9-]{6,40}$/;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,7})?)?$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?(?:Z|[+-]\d{2}:?\d{2})$/;
// Epoch milliseconds between 2000 and 2100.
const EPOCH_MS = [946_684_800_000, 4_102_444_800_000] as const;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf/i;
// No wording of the system's own has been seen: states take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** The guide search on the tenant's API. */
export function dlcLookupUrl(tenant: DlcTenant, number: string): string {
  if (!API.test(tenant.api)) throw new TypeError(`DLC API base must be https://api-<tenant>.logisticscargo.net: ${tenant.api}`);
  return `${tenant.api}/searchStatusGuide?guide=${encodeURIComponent(number)}`;
}

/** A DLC guide, upper case and without spaces. */
export function normalizeDlcNumber(raw: string, tenant: DlcTenant): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(tenant.carrier, `${tenant.provider} guides are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A state's date: an instant where the system gives one, else its wall clock or its day. */
function stateClock(value: unknown, tenant: DlcTenant): Pick<CarrierEvent, 'time' | 'local_time'> {
  if (typeof value === 'number' && Number.isInteger(value) && value >= EPOCH_MS[0] && value < EPOCH_MS[1]) {
    return { time: new Date(value).toISOString() };
  }
  const raw = text(value, 40);
  if (INSTANT.test(raw) && Number.isFinite(Date.parse(raw))) return { time: new Date(Date.parse(raw)).toISOString() };
  const local = LOCAL.exec(raw);
  if (local) {
    const [year, month, day, hour, minute, second] = local.slice(1).map((part) => (part === undefined ? undefined : Number(part)));
    const date = new Date(Date.UTC(year!, month! - 1, day, hour ?? 0, minute ?? 0, second ?? 0));
    if (date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day
      && (hour === undefined || (date.getUTCHours() === hour && date.getUTCMinutes() === minute && (second ?? 0) < 60))) {
      return { local_time: hour === undefined ? raw.slice(0, 10) : `${raw.slice(0, 10)}T${local[4]}:${local[5]}:${local[6] ?? '00'}` };
    }
  }
  throw new SchemaError(tenant.carrier, `${tenant.provider} returned an invalid state date`);
}

const sortKey = (event: CarrierEvent) => event.time ?? event.local_time ?? '';

/**
 * The reply for one guide. An empty `states`, a bare `{"status":false}` or the system's "Guide not found" is a guide
 * the forwarder does not hold; any other failure is inconclusive. Visible states are read as the page reads them,
 * newest first: each state's text, with its notes, on its date, staged by the shared wording rules. The latest
 * state that names an onward carrier the catalog knows gives the delivery carrier and its number.
 */
export function parseDlcReply(body: string, raw: string, tenant: DlcTenant): CarrierResult {
  normalizeDlcNumber(raw, tenant);
  const reply = body.replace(/^\uFEFF/, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(reply);
  } catch {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(tenant.carrier, `${tenant.provider} answered with a browser check`);
    throw new SchemaError(tenant.carrier, `${tenant.provider} returned a reply that is not its guide JSON`);
  }
  if (!isRecord(payload) || typeof payload.status !== 'boolean') throw new SchemaError(tenant.carrier, `${tenant.provider} returned an invalid reply`);
  if (!payload.status) {
    if (Object.keys(payload).length === 1 || payload.code === 'GNF') {
      throw new NotFoundError(tenant.carrier, `${tenant.provider} has no guide under this number`);
    }
    throw new IndeterminateError(tenant.carrier, `${tenant.provider} did not complete the lookup`);
  }
  const states = payload.states;
  if (!Array.isArray(states) || states.length > MAX_ROWS) throw new SchemaError(tenant.carrier, `${tenant.provider} returned an invalid reply`);
  if (!states.length) throw new NotFoundError(tenant.carrier, `${tenant.provider} has no guide under this number`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  let partner: { carrier: string; number: string } | undefined;
  for (const state of states as unknown[]) {
    if (!isRecord(state)) throw new SchemaError(tenant.carrier, `${tenant.provider} returned an invalid state`);
    if (state.hide === true) continue;
    const clock = stateClock(state.date, tenant);
    const status = text(state.status, 300);
    const notes = text(state.notes, 500);
    const description = status && notes && notes !== status ? `${status}: ${notes}` : status || notes;
    if (!description) continue;
    const key = JSON.stringify([clock, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(status || notes, 'in_transit');
    events.push({ ...clock, description, ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) });
    const onward = carrierIdFromName(text(state.carrierName, 80));
    const track = text(state.track, 60).toUpperCase().replace(/\s+/gu, '');
    if (onward && onward !== tenant.carrier && TRACK.test(track)) partner = { carrier: onward, number: track };
  }
  if (!events.length) throw new NoHistoryError(tenant.carrier);
  // The system keeps states oldest first and the page turns them around; a list already newest first is kept.
  if (events.length > 1 && sortKey(events[0]!) < sortKey(events.at(-1)!)) events.reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.time ? {} : { last_update_local: latest.local_time! }),
    expected_delivery: null,
    ...(partner ? { delivery_carrier: partner.carrier, delivery_tracking_number: partner.number } : {}),
    events,
  };
}

/** One lookup: the page's request, then the reply read for the guide. Only HTTP 200 is an answer. */
async function readDlc(tenant: DlcTenant, number: string, options: { fetcher?: typeof fetch; userAgent?: string },
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(dlcLookupUrl(tenant, number), {
    signal, headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: tenant.carrier, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 400, 403, 404, 405, 410] });
  if (response.status !== 200) {
    if (response.status === 403 && CHALLENGE.test(decodeText(bytes).slice(0, 64_000))) {
      throw new ChallengeError(tenant.carrier, `${tenant.provider} answered with a browser check`);
    }
    throw new TransportError(tenant.carrier, `${tenant.provider} guide search is unavailable`, { status: response.status });
  }
  return parseDlcReply(decodeText(bytes, 'utf-8'), number, tenant);
}

/** The tracker: one lookup, and one more when the first fails to reach the server or hangs. */
export class DlcTracker {
  constructor(private readonly tenant: DlcTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeDlcNumber(raw, this.tenant);
    const read = (signal: AbortSignal, timeoutMs: number) => readDlc(this.tenant, number,
      { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

/** The adapter for one DLC tenant. */
export function dlcAdapter(tenant: DlcTenant): AdapterFactory {
  return (environment) => {
    const tracker = new DlcTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => normalizeDlcNumber(number, tenant))),
    };
  };
}
