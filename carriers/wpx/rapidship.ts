/**
 * CXT Software's RapidShip portal, which WPX and other couriers each run on a tenant of their own,
 * `<tenant>.cxtsoftware.net/rapidship/`. The Quick Track page posts the numbers, joined with ", ", as one JSON
 * string to `CxtWebService/CXTWCF.svc/v2/Shipments/Summaries` with the search type `TRACKING` and a window of
 * order dates, and lists the reply's `summaries`. A row is an on-demand order (`ONDEMAND`), with the times it was
 * ordered, picked up and delivered, or a route stop (`ROUTESTOP`), a pickup or a delivery (`typeDescription`), with
 * the times the driver arrived and completed it. A row also gives the order number (`id`), the customer's reference
 * (`reference1`), the origin and destination, the delivery estimate, who signed or where it was left (`pod`) and
 * `statusDescription`, which the page reads only for `CANCELED`. A delivery's destination is the recipient's.
 *
 * Each time is an object whose `timeStamp` is the instant in milliseconds, beside the date, time and zone
 * abbreviation the page shows on the tenant's clock. A number the tracker does not hold gets no rows. Each carrier
 * keeps its host (or its hosts, for a courier that runs a tenant per market), name and clock; this module holds the
 * request and the parser they share.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import {
  IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

/** One carrier's tenant of the portal. */
export interface RapidShipTenant {
  /** The catalog id. */
  readonly carrier: string;
  /** The name errors carry. */
  readonly provider: string;
  /** The tenant's host, as `https://01000.cxtsoftware.net`. */
  readonly origin: string;
  /**
   * The hosts of the courier's other tenants, for a courier that runs one per market: a number may be on any of
   * them, so a lookup searches them all at once.
   */
  readonly others?: readonly string[];
  /** The zone of the tenant's clock, on which the searched order dates fall. */
  readonly zone: string;
}

export const RAPIDSHIP_MAX_BYTES = 512 * 1024;
/** The page lists twelve rows a page; one lookup asks the first page. */
export const RAPIDSHIP_PAGE_SIZE = 12;
/** The tracker refuses a window longer than 62 days. */
const WINDOW_DAYS_BACK = 60;
// The portal publishes no layout: 4 to 30 letters, digits and hyphens, with a digit. A comma would split the search.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{2,28}[A-Z0-9]$/;
const DAY_MS = 86_400_000;

/** The rows carry milestones, not coded scans: the shared wording rules stage the adapter's labels. */
export const rapidShipStatusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** The tenant's Quick Track page, sent as the Referer. */
export const rapidShipPage = (tenant: RapidShipTenant, origin = tenant.origin) => `${origin}/rapidship/`;

/** The search the Quick Track page posts to. */
export const rapidShipLookup = (tenant: RapidShipTenant, origin = tenant.origin) => `${origin}/CxtWebService/CXTWCF.svc/v2/Shipments/Summaries`;

/** A number for a RapidShip tracker, upper case and without spaces. */
export function normalizeRapidShipNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} numbers are 4 to 30 letters, digits and hyphens`);
  return number;
}

/** The order dates a lookup searches: the last 60 days on the tenant's clock, and tomorrow for a clock ahead of it. */
export function rapidShipSearchWindow(now: Date, zone: string): { beginDate: string; endDate: string } {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const midnight = Date.parse(`${today}T00:00:00Z`);
  const day = (offset: number) => new Date(midnight + offset * DAY_MS).toISOString().slice(0, 10);
  return { beginDate: day(-WINDOW_DAYS_BACK), endDate: day(1) };
}

/** A milestone's instant, or null when the row has none. */
function readInstant(provider: string, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) throw new SchemaError(provider, `${provider} returned an invalid time`);
  const stamp = value.timeStamp;
  if (typeof stamp === 'number' && Number.isFinite(stamp) && stamp > 946_684_800_000 && stamp < 8_640_000_000_000_000) {
    return new Date(stamp).toISOString();
  }
  // The page shows a time whenever it has a date: a date without its instant is a changed layout.
  if (stamp == null && !text(value.formattedDate, 40)) return null;
  throw new SchemaError(provider, `${provider} returned an invalid time`);
}

/** A place as the page shows it, city and state. */
function place(provider: string, value: unknown): string {
  if (value === null || value === undefined) return '';
  if (!isRecord(value)) throw new SchemaError(provider, `${provider} returned an invalid address`);
  return [text(value.city, 80), text(value.state, 40)].filter(Boolean).join(', ');
}

// What a driver writes for a name: a place, or a word for no one.
const SPOT = /^(?:left|placed|dropped)\b|\b(?:door|dock|porch|garage|desk|reception|lobby|locker|gate|(?:mail|parcel) ?(?:box|room))\b/iu;
const NOBODY = /^(?:n\/?a|none|null|unknown|pod|signed|signature|no (?:one|sign\w*)|customer|recipient|consignee|receiver)$/iu;

/** Who a delivery is for and where, as its destination gives them. */
function recipientOf(value: unknown): Pick<CarrierResult, 'receiver_name' | 'receiver_address'> {
  if (!isRecord(value)) return {};
  const name = text(value.name, 120), zip = text(value.zip, 12);
  const address = [[text(value.city, 80), text(value.state, 40)].filter(Boolean).join(', '), zip].filter(Boolean).join(' ');
  return { ...(name ? { receiver_name: name } : {}), ...(address ? { receiver_address: address } : {}) };
}

/** Whether the row is the order or reference asked for. */
function names(row: Record<string, unknown>, number: string, field: 'id' | 'reference1'): boolean {
  const value = row[field];
  if (field === 'id') return typeof value === 'number' && /^\d+$/.test(number) && Number(number) === value;
  return typeof value === 'string' && value.trim().toUpperCase() === number;
}

/** The row for the number: the order of that number, else the order of that reference, else the only row. */
function rowFor(provider: string, rows: readonly Record<string, unknown>[], number: string, total: unknown): Record<string, unknown> {
  const byId = rows.filter((row) => names(row, number, 'id'));
  if (byId.length === 1) return byId[0]!;
  if (byId.length > 1) throw new IndeterminateError(provider, `${provider} answered several orders for the number`);
  const byReference = rows.filter((row) => names(row, number, 'reference1'));
  const candidates = byReference.length ? byReference : rows;
  if (candidates.length === 1 && (typeof total !== 'number' || total <= 1 || byReference.length === 1)) return candidates[0]!;
  // Several orders share a reference, or the search matched rows by a field the reply does not echo.
  throw new IndeterminateError(provider, `${provider} answered several orders for the number`);
}

type Milestone = { field: string; description: string; at: 'origin' | 'destination' | null };

const ON_DEMAND: readonly Milestone[] = [
  { field: 'ordered', description: 'Ordered', at: null },
  { field: 'pickedUp', description: 'Picked up', at: 'origin' },
  { field: 'delivered', description: 'Delivered', at: 'destination' },
];

/** A route stop's milestones, worded for its kind; the stop's place is the row's destination. */
function stopMilestones(kind: string): readonly Milestone[] {
  if (/pick\s*-?\s*up/iu.test(kind)) {
    return [{ field: 'arrivalTime', description: 'Driver at the pickup stop', at: 'destination' },
      { field: 'completedTime', description: 'Picked up', at: 'destination' }];
  }
  if (/deliver/iu.test(kind)) {
    return [{ field: 'arrivalTime', description: 'Driver arrived at the delivery stop', at: 'destination' },
      { field: 'completedTime', description: 'Delivered', at: 'destination' }];
  }
  return [{ field: 'arrivalTime', description: 'Driver at the stop', at: 'destination' },
    { field: 'completedTime', description: 'Stop completed', at: 'destination' }];
}

/** The order's milestones newest first, staged by their wording, and its delivery estimate. */
export function parseRapidShipReply(body: string, raw: string, provider: string): CarrierResult {
  const number = normalizeRapidShipNumber(raw, provider);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(provider, `${provider} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(provider, `${provider} returned an invalid reply`);
  // A refused search answers its error in place of the rows.
  if (!('summaries' in reply) && (typeof reply.errorCode === 'string' || typeof reply.generalMsg === 'string')) {
    throw new IndeterminateError(provider, `${provider} refused the lookup`);
  }
  if (!Array.isArray(reply.summaries) || reply.summaries.length > 100) throw new SchemaError(provider, `${provider} returned an invalid list of orders`);
  if (!reply.summaries.length) throw new NotFoundError(provider);
  if (!reply.summaries.every(isRecord)) throw new SchemaError(provider, `${provider} returned an invalid order`);
  const row = rowFor(provider, reply.summaries, number, reply.totalResults);

  const type = text(row.type, 20).toUpperCase();
  const milestones = type === 'ONDEMAND' ? ON_DEMAND : type === 'ROUTESTOP' ? stopMilestones(text(row.typeDescription, 40)) : null;
  if (!milestones) throw new SchemaError(provider, `${provider} returned an order of an unknown type`);
  const places = { origin: place(provider, row.origin), destination: place(provider, row.destination) };
  const events: CarrierEvent[] = [];
  const add = (time: string | null, description: string, location: string) => {
    if (!time) return;
    const worded = classifyWording(description, 'in_transit');
    events.push({ time, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  };
  for (const milestone of milestones) {
    add(readInstant(provider, row[milestone.field]), milestone.description, milestone.at ? places[milestone.at] : '');
  }
  const canceled = text(row.statusDescription, 40).toUpperCase() === 'CANCELED';
  if (canceled) add(readInstant(provider, row.statusTimestamp), 'Canceled', '');
  if (!events.length) throw new NoHistoryError(provider, undefined, { reason: 'listed' });

  // Newest first; the milestones' own order breaks ties.
  events.reverse().sort((a, b) => (a.time! < b.time! ? 1 : a.time! > b.time! ? -1 : 0));
  const latest = events[0]!;
  // A canceled order stays canceled whatever its milestones; the page marks it so with or without a time.
  const lead = canceled ? { stage: 'exception', stage_source: classifyWording('Canceled', 'in_transit').source } : leadingScan(events, rapidShipStatusMap);
  const stage = lead?.stage as Stage | undefined;
  const done = events.some((event) => event.stage === 'delivered');
  const eta = done || canceled ? null : readInstant(provider, row.deliverEta);
  // Who signed, or where the driver left it. A pickup stop's destination and signer are the sender's.
  const pickup = type === 'ROUTESTOP' && !/deliver/iu.test(text(row.typeDescription, 40));
  const pod = stage === 'delivered' && !pickup ? text(row.pod, 80) : '', named = /\p{L}{2}/u.test(pod) && !NOBODY.test(pod);
  const recipient = pickup ? {} : recipientOf(row.destination);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: eta,
    ...recipient,
    ...(named ? SPOT.test(pod) ? { delivery_note: pod } : { signed_by: pod } : {}),
    events,
  };
}

/**
 * The answer of a courier's tenants together: the order the one tenant that holds it gives, else the first failure
 * other than an empty search, since a tenant that could not be read may hold the order, else not found.
 */
export function rapidShipAcross(provider: string, outcomes: readonly PromiseSettledResult<CarrierResult>[]): CarrierResult {
  const found = outcomes.filter((outcome) => outcome.status === 'fulfilled');
  if (found.length > 1) throw new IndeterminateError(provider, `${provider} answered orders for the number on several of its tenants`);
  if (found.length === 1) return found[0]!.value;
  const rejected = outcomes.filter((outcome) => outcome.status === 'rejected');
  const failed = rejected.find((outcome) => !(outcome.reason instanceof NotFoundError)) ?? rejected[0];
  throw failed ? failed.reason : new NotFoundError(provider);
}

export class RapidShipTracker {
  constructor(private readonly tenant: RapidShipTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The number asked for as one tenant's Quick Track page asks, alone, over the last 60 days of orders. */
  private async search(origin: string, number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { tenant: { provider, zone } } = this;
    const query = new URLSearchParams({ trackingType: 'TRACKING', ...rapidShipSearchWindow(new Date(), zone),
      pageNum: '1', pageSize: String(RAPIDSHIP_PAGE_SIZE) });
    const { response, bytes } = await fetchBounded(`${rapidShipLookup(this.tenant, origin)}?${query}`, {
      method: 'POST',
      signal,
      headers: {
        Accept: 'application/json', 'Content-Type': 'application/json', CallingApplication: 'Rapidship',
        Origin: origin, Referer: rapidShipPage(this.tenant, origin), 'User-Agent': userAgentOf(this.options.userAgent),
      },
      body: JSON.stringify(number),
    }, { provider, fetcher: this.options.fetcher, maxBytes: RAPIDSHIP_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(provider);
    // A refused search answers 400 with its error, which the parser reads as inconclusive. A redirect, a sign-in
    // or a missing route is a moved service, not a missing parcel.
    if (response.status !== 200 && response.status !== 400) {
      throw new TransportError(provider, `${provider} tracker is unavailable`, { status: response.status });
    }
    return parseRapidShipReply(decodeText(bytes, 'utf-8'), number, provider);
  }

  /** The number searched on the courier's tenant, or on all of its tenants at once. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { origin, others = [], provider } = this.tenant;
    if (!others.length) return this.search(origin, number, signal, timeoutMs);
    const outcomes = await Promise.allSettled([origin, ...others].map((host) => this.search(host, number, signal, timeoutMs)));
    return rapidShipAcross(provider, outcomes);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeRapidShipNumber(raw, this.tenant.provider);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

/** A tenant's adapter: a search per number, and recognition by that search. */
export function rapidShipAdapter(tenant: RapidShipTenant): AdapterFactory {
  return (environment) => {
    const tracker = new RapidShipTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => normalizeRapidShipNumber(number, tenant.provider))),
    };
  };
}
