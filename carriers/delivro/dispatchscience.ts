/**
 * The tracker of Dispatch Science, a courier dispatch platform that gives each courier account its
 * own host, `<tenant>.dsapp.io`. The account's tracking page, `/customer/<order id>`, asks
 * `GET /api/v1/orders/tracking/<order id>` on the same host, without a session, token or cookie,
 * and the platform answers in JSON: the order, with the order id again, or HTTP 404 and the
 * framework's bare problem document for an order id the account holds nothing for. The checkpoint
 * wordings and the order status codes are the platform's (`status.ts`), in the language asked.
 */
import { DateTime } from 'luxon';
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, MaintenanceError, NoHistoryError, NotFoundError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { dispatchScienceOrder, dispatchScienceStage, dispatchScienceStatusMap, statusMap, type DispatchScienceWordings } from './status.js';

export interface DispatchScienceTenant {
  readonly carrier: string;
  readonly provider: string;
  /** The account's host on the platform, as `delivro.dsapp.io`. */
  readonly host: string;
  /** Wordings seen on this courier's tracker beyond the platform's, with its `status.ts` map built from them. */
  readonly wordings?: DispatchScienceWordings;
}

export interface DispatchScienceOptions { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string }

// An order with five checkpoints is about 3 kB.
const MAX_BYTES = 256 * 1024;
const MAX_SCANS = 300;
// A busy host can take about twenty seconds to say it holds nothing for an order id, so the first
// try, which gets half of the budget, has time for that answer.
const DEFAULT_BUDGET_MS = 45_000;
const REDIRECTS = [301, 302, 303, 307, 308];
const JSON_TYPE = /^application\/(?:problem\+)?json\b/i;
// The platform's order ids are a courier's own: letters and digits, with at least one digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-06-30T17:44:19.839656-04:00": an instant with the offset it was written at, to a fraction of a second.
const INSTANT = /^(\d{4})-\d{2}-\d{2}T(\d{2}):\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$/;
// The order status, which the reply writes in digits; 91 is a cancelled order.
const CODE = /^\d{1,3}$/;
const CANCELLED = '91';
// A firewall's, CDN's or bot check's page in place of the tracker's JSON.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected|403 Forbidden)|_cf_chl_opt|cf-turnstile|challenge-platform|captcha|The request is blocked/i;

/** An order id for a Dispatch Science tracker: letters and digits, in capitals, with at least one digit. */
export function normalizeDispatchScienceNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} looks orders up by 6 to 40 letters and digits`);
  return number;
}

/** The tracker's address for one order id, as the page's script builds it. */
export function dispatchScienceLookupUrl(number: string, tenant: DispatchScienceTenant): string {
  return `https://${tenant.host}/api/v1/orders/tracking/${encodeURIComponent(number)}`;
}

/** The tracking page for one order id, which makes the lookup. */
export function dispatchSciencePageUrl(number: string, tenant: DispatchScienceTenant): string {
  return `https://${tenant.host}/customer/${encodeURIComponent(number)}`;
}

/** Whether a reply is a block page instead of the tracker's JSON. */
export function isDispatchScienceBlocked(body: string): boolean {
  return BLOCKED.test(body.slice(0, 64_000));
}

/**
 * Whether a reply is the tracker's answer, with HTTP 404, for an order id it holds nothing for:
 * the framework's bare problem document, without an order.
 */
export function isDispatchScienceNotFound(payload: unknown): boolean {
  return isRecord(payload) && payload.status === 404 && payload.title === 'Not Found'
    && payload.orderId === undefined && payload.detail === undefined && payload.errors === undefined;
}

/** The tracker's reply as JSON, or the reason it is not one. */
export function dispatchScienceJson(body: string, provider: string): unknown {
  try {
    return JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (isDispatchScienceBlocked(body)) throw new ChallengeError(provider, `${provider} answered with a browser check`, { cause });
    throw new SchemaError(provider, `${provider} returned a reply that is not JSON`, { cause });
  }
}

/** The reading of one reply, for the courier that asked. */
class Reply {
  constructor(readonly tenant: DispatchScienceTenant) {}

  invalid(message: string): never {
    throw new SchemaError(this.tenant.provider, `${this.tenant.provider} returned ${message}`);
  }

  /** A text field, which the reply writes as a string or null. */
  text(value: unknown, max: number): string {
    if (value === null || value === undefined) return '';
    if (typeof value !== 'string' || value.length > max) return this.invalid('an invalid field');
    return clean(value, max);
  }

  /** The order status code in digits, or empty when the reply gives none. */
  statusCode(value: unknown): string {
    if (value === null || value === undefined || value === '') return '';
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < 1000) return String(value);
    if (typeof value === 'string' && CODE.test(value)) return String(Number(value));
    return this.invalid('an invalid order status');
  }

  /**
   * One checkpoint: its instant, its wording, the notes under it in brackets and whether the tracker
   * flags it as an interruption. The support line beside an interruption is not read.
   */
  scan(row: unknown, index: number): Scan {
    if (!isRecord(row)) return this.invalid('an invalid checkpoint');
    const description = this.text(row.description, 300) || this.invalid('a checkpoint without its wording');
    const time = instant(row.timestamp) ?? this.invalid('an invalid checkpoint time');
    if (row.interruption !== undefined && row.interruption !== null && typeof row.interruption !== 'boolean') {
      return this.invalid('an invalid interruption flag');
    }
    const staged = dispatchScienceStage(description, row.interruption === true, this.tenant.wordings);
    const notes = [...new Set([note(row.additionalInfo), note(row.additionalCheckpointInfo)].filter(Boolean))];
    const words = notes.length ? `${description} (${notes.join('; ')})` : description;
    return {
      event: { time: time.iso, description: words, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) },
      timestamp: time.timestamp,
      index,
    };
  }
}

/** Free text the reply may give, or '' when it holds no word. */
function note(value: unknown): string {
  return typeof value === 'string' && /[\p{L}\d]/u.test(value) ? clean(value, 300) : '';
}

interface Scan {
  event: CarrierEvent;
  timestamp: number;
  index: number;
}

/**
 * An instant as the reply writes it, with the offset it states, to the second; null when it is not
 * one. Date libraries accept hour 24, so the hour is checked here.
 */
function instant(value: unknown): { iso: string; timestamp: number } | null {
  const parts = typeof value === 'string' ? INSTANT.exec(value) : null;
  if (!parts || Number(parts[1]) < 2000 || Number(parts[2]) > 23) return null;
  const parsed = DateTime.fromISO(value as string, { setZone: true });
  if (!parsed.isValid) return null;
  return { iso: parsed.startOf('second').toISO({ suppressMilliseconds: true }), timestamp: parsed.toMillis() };
}

/** Newest first, as the tracker lists them; an oldest-first list is turned round, ties kept in its order. */
function newestFirst(scans: Scan[]): CarrierEvent[] {
  const ordered = scans.length > 1 && scans[0]!.timestamp < scans.at(-1)!.timestamp
    ? scans.reverse().map((item, index) => ({ ...item, index })) : scans;
  return ordered.sort((a, b) => b.timestamp - a.timestamp || a.index - b.index).map(({ event }) => event);
}

type Estimate = Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from' | 'unread_estimates'>;

/**
 * The estimate the page shows for an order not yet delivered: its ETA when the order is on a
 * route, else the drop-off window. A field that is not an instant is named as unread.
 */
function estimate(payload: Record<string, unknown>): Estimate {
  if (payload.eta !== null && payload.eta !== undefined) {
    const eta = instant(payload.eta);
    return eta ? { expected_delivery: eta.iso } : { expected_delivery: null, ...unreadEstimates({ eta: payload.eta }) };
  }
  if ((payload.dropoffFromTime ?? null) === null && (payload.dropoffToTime ?? null) === null) return { expected_delivery: null };
  const from = instant(payload.dropoffFromTime);
  const to = instant(payload.dropoffToTime);
  if (!from || !to || from.timestamp > to.timestamp) {
    return { expected_delivery: null, ...unreadEstimates({ dropoffFromTime: payload.dropoffFromTime, dropoffToTime: payload.dropoffToTime }) };
  }
  return { expected_delivery: to.iso, ...(from.timestamp < to.timestamp ? { expected_delivery_from: from.iso } : {}) };
}

/**
 * The reply of `<tenant>.dsapp.io/api/v1/orders/tracking/{number}`. It repeats the order id, gives
 * the order's status code, the drop-off window or an ETA, the delivery's instant, and the
 * checkpoints newest first, each with an instant and its offset, a wording and the order's status
 * code when it was written. Instants keep the offset the reply states.
 *
 * The drop-off town is the recipient's. The pickup town, the drop-off and driver positions on the
 * map, the signature flags, the support line and the branding are never read.
 */
export function parseDispatchScience(payload: unknown, raw: string, tenant: DispatchScienceTenant): CarrierResult {
  const { provider } = tenant;
  const reply = new Reply(tenant);
  const number = normalizeDispatchScienceNumber(raw, provider);
  if (!isRecord(payload) || typeof payload.orderId !== 'string') return reply.invalid('an unexpected reply');
  // The reply repeats the order id, in capitals whatever case was asked.
  if (normalizeTrackingNumber(payload.orderId).toUpperCase() !== number) {
    throw new IndeterminateError(provider, `${provider} answered for another order`);
  }
  if (payload.history !== undefined && payload.history !== null && !Array.isArray(payload.history)) {
    return reply.invalid('an invalid history');
  }
  const rows = (payload.history ?? []) as unknown[];
  if (rows.length > MAX_SCANS) return reply.invalid('too many checkpoints');
  const events = newestFirst(rows.map((row, index) => reply.scan(row, index)));

  const code = reply.statusCode(payload.status);
  const order = code ? dispatchScienceOrder(code) : undefined;
  const deliveredAt = payload.statusDeliveredDate === null || payload.statusDeliveredDate === undefined
    ? undefined : instant(payload.statusDeliveredDate) ?? reply.invalid('an invalid delivery time');
  // The page shows an estimate only for an order not yet delivered; a cancelled order has none.
  const estimated: Estimate = deliveredAt || code === CANCELLED ? { expected_delivery: null } : estimate(payload);
  const delivered = deliveredAt ? { delivered_at: deliveredAt.iso } : {};
  const town = note(payload.dropoffCity);
  const recipient = town ? { receiver_address: town } : {};

  const newest = events[0];
  if (!newest) {
    // An order without checkpoints stands on its status code, when the page names it.
    if (!order) throw new NoHistoryError(provider);
    return {
      status: languageStageStatus(order.stage), current_stage: order.stage, current_stage_source: 'carrier_map',
      provider_code: code, last_status_text: order.label, last_update: null, ...estimated, ...delivered,
      ...recipient, summary_only: true, events: [],
    };
  }
  // The newest staged checkpoint leads; the order's status code stands in when none does.
  const lead = leadingScan(events, tenant.wordings ? dispatchScienceStatusMap(tenant.wordings) : statusMap);
  const stage = (lead?.stage ?? order?.stage) as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead?.stage ? lead.stage_source! : 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    ...estimated,
    ...delivered,
    ...recipient,
    events,
  };
}

/** One lookup on the courier's host: the request the tracking page's script makes. */
export async function readDispatchScience(number: string, tenant: DispatchScienceTenant, options: DispatchScienceOptions,
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { provider } = tenant;
  // The page's script sends Angular's Accept and a JSON content type, no token or cookie; the
  // checkpoints come in the language asked, English here.
  const { response, bytes } = await fetchBounded(dispatchScienceLookupUrl(number, tenant), { method: 'GET', signal, headers: {
    Accept: 'application/json, text/plain, */*', 'Accept-Language': 'en', 'Content-Type': 'application/json',
    Referer: dispatchSciencePageUrl(number, tenant), 'User-Agent': userAgentOf(options.userAgent),
  } }, { provider, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: MAX_BYTES, redirect: 'manual',
    fetcher: options.fetcher, allowHttpStatuses: [...REDIRECTS, 403, 404, 410, 503] });
  const { status } = response;
  const body = decodeText(bytes);
  const json = JSON_TYPE.test(response.headers.get('content-type') ?? '');
  if (status === 403 || status === 503) {
    if (isDispatchScienceBlocked(body)) throw new ChallengeError(provider, `${provider} answered with a browser check`, { status });
    if (status === 403) throw new ChallengeError(provider, `${provider} refused the lookup`, { status });
    throw new MaintenanceError(provider, undefined, { status });
  }
  if (status === 404 && json) {
    // An order id the tracker holds nothing for gets a 404 and the framework's bare problem
    // document. It does not repeat the id; the stateless request for it does.
    if (isDispatchScienceNotFound(dispatchScienceJson(body, provider))) throw new NotFoundError(provider);
    throw new IndeterminateError(provider, `${provider} did not complete the lookup`, { status });
  }
  // A redirect, or a 404 without the problem document, as a missing route gives, is a moved tracker.
  if (status !== 200) throw new TransportError(provider, `${provider} tracking is unavailable`, { status });
  if (!json) {
    if (isDispatchScienceBlocked(body)) throw new ChallengeError(provider, `${provider} answered with a browser check`, { status });
    throw new SchemaError(provider, `${provider} answered with a page instead of its tracking reply`);
  }
  return parseDispatchScience(dispatchScienceJson(body, provider), number, tenant);
}

/** A courier's tracker on the platform, read once, and once more after a request fails to reach it or hangs. */
export class DispatchScienceTracker {
  constructor(readonly tenant: DispatchScienceTenant, private readonly options: DispatchScienceOptions = {}) {}

  private read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    return readDispatchScience(number, this.tenant, { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeDispatchScienceNumber(raw, this.tenant.provider);
    // The first try gets half of the budget.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

/**
 * The adapter of a courier that tracks its orders on its own host of the platform. No recognition:
 * no detection rule offers these couriers for their order ids, so preflight never asks them.
 */
export const dispatchScienceAdapter = (tenant: DispatchScienceTenant): AdapterFactory => (environment) => {
  const tracker = new DispatchScienceTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
