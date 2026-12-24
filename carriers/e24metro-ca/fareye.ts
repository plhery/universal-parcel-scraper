import { DateTime } from 'luxon';
import type { TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, MaintenanceError, NoHistoryError, NotFoundError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

/**
 * One merchant's public search page on FarEye, a delivery management platform: the page's
 * `encodedString` scopes the search to the merchant's parcels.
 */
export interface FarEyeTenant {
  /** The carrier's id. */
  readonly carrier: string;
  /** The carrier's name, as errors give it. */
  readonly provider: string;
  /** The FarEye region the search page is on, `https://` and the host. */
  readonly origin: string;
  /** The search page's `encodedString`, the same for every visitor. */
  readonly key: string;
  /** The language the search page asks in, when its address sets one. */
  readonly language?: string;
  /** The number as the search is asked it; throws `InvalidInputError` for a shape the carrier cannot issue. */
  readonly normalize: (raw: string) => string;
  /** A status's stage by its wording. */
  readonly stage: (wording: string) => ClassifiedWording | null;
  /** The status map whose leading scan decides the stage. */
  readonly statusMap: CarrierStatusMap;
}

// A search reply is about 1.5 kB and a delivered parcel's statuses about 4 kB.
export const FAREYE_MAX_BYTES = 256 * 1024;
/** The search's whole reply for a number it holds no parcel for. */
export const FAREYE_NOT_FOUND = 'NO URL FOUND';

// "2026-08-04 18:28:57".
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
// A firewall's, CDN's or bot check's page in place of the tracker's reply.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected|403 Forbidden)|_cf_chl_opt|cf-turnstile|challenge-platform|captcha|The request is blocked|awswaf/i;
const MAX_ROWS = 500;
const REDIRECTS = [301, 302, 303, 307, 308];
const DEFAULT_BUDGET_MS = 15_000;

/** The search page for a number, the page a person opens. */
export const fareyeSearchPage = (tenant: FarEyeTenant, number: string) => `${tenant.origin}/universal-search?encodedString=${
  encodeURIComponent(tenant.key)}${tenant.language ? `&lang=${tenant.language}` : ''}&param1=${encodeURIComponent(number)}`;

/** The search the page makes for a number. */
export const fareyeSearchUrl = (tenant: FarEyeTenant, number: string) => `${tenant.origin}/app/rest/get_universal_tracking_url?encodedString=${
  encodeURIComponent(tenant.key)}&param1=${encodeURIComponent(number)}&settingType=BASIC${tenant.language ? `&language=${tenant.language}` : ''}`;

/** The statuses of the parcel the page's token names, as the page asks them. */
export const fareyeStatusesUrl = (tenant: FarEyeTenant, token: string) => `${tenant.origin}/app/rest/get_last_mile_and_status_details?url=${
  encodeURIComponent(token)}&isReturn=false&isMultiShipment=false&universalTracking=true`;

/** Whether a reply is a block page instead of the tracker's. */
export function isFarEyeBlocked(body: string): boolean {
  return BLOCKED.test(body.slice(0, 64_000));
}

const invalid = (tenant: FarEyeTenant, message: string): never => { throw new SchemaError(tenant.provider, `${tenant.provider} ${message}`); };
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * The token of the parcel's page in the reply of `get_universal_tracking_url`, the search the
 * tracking page makes: a bracketed list of the page in each language the tracker offers, the first
 * of which the page opens, or `NO URL FOUND`.
 */
export function fareyeToken(tenant: FarEyeTenant, body: string): string {
  const reply = body.replace(/^\uFEFF/, '').trim();
  if (reply === FAREYE_NOT_FOUND) throw new NotFoundError(tenant.provider);
  if (isFarEyeBlocked(reply)) throw new ChallengeError(tenant.provider, `${tenant.provider} answered with a browser check`);
  if (!reply.startsWith('[') || !reply.endsWith(']')) return invalid(tenant, 'returned an unexpected search reply');
  const first = reply.slice(1, -1).split(',')[0]!.trim();
  // The tracker's page for one parcel, its query an opaque token.
  const link = new RegExp(`^${escaped(tenant.origin)}/universal-tracking\\?([A-Za-z0-9+/]{20,400}={0,2})#/$`);
  return link.exec(first)?.[1] ?? invalid(tenant, 'returned a search reply without a tracking page');
}

/** The tracker's reply as JSON, or the reason it is not one. */
export function fareyeJson(tenant: FarEyeTenant, body: string): unknown {
  try {
    return JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (isFarEyeBlocked(body)) throw new ChallengeError(tenant.provider, `${tenant.provider} answered with a browser check`, { cause });
    throw new SchemaError(tenant.provider, `${tenant.provider} returned a reply that is not JSON`, { cause });
  }
}

/** A UTC clock as the reply writes it, or null; date libraries accept hour 24, so the hour is checked here. */
function utc(value: unknown): DateTime | null {
  const parts = typeof value === 'string' ? CLOCK.exec(value.trim()) : null;
  if (!parts || Number(parts[1]) < 2000 || Number(parts[4]) > 23) return null;
  const parsed = DateTime.fromFormat(parts[0], 'yyyy-MM-dd HH:mm:ss', { zone: 'utc' });
  return parsed.isValid ? parsed : null;
}

interface Row {
  reference: string;
  event: CarrierEvent;
  at: number;
  index: number;
}

/**
 * One status as the reply writes it: the number, the wording and the clock in UTC (`statusClientTime`,
 * which the page shows with " UTC"). The clock of the merchant's zone beside it (`statusTime`) and the
 * remarks are not read.
 */
function rowOf(tenant: FarEyeTenant, value: unknown, index: number): Row {
  if (!isRecord(value)) return invalid(tenant, 'returned an invalid status');
  if (typeof value.referenceNumber !== 'string') return invalid(tenant, 'returned a status without its number');
  if (typeof value.status !== 'string' || value.status.length > 500) return invalid(tenant, 'returned a status without its wording');
  const description = clean(value.status, 300);
  if (!description) return invalid(tenant, 'returned a status without its wording');
  const instant = utc(value.statusClientTime) ?? invalid(tenant, 'returned a status without its time');
  const staged = tenant.stage(description);
  return {
    reference: normalizeTrackingNumber(value.referenceNumber).toUpperCase(),
    at: instant.toMillis(),
    index,
    event: {
      time: instant.toISO({ suppressMilliseconds: true })!,
      description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    },
  };
}

/** The statuses of the parcel's delivery, as the page picks them: the list of the job it tracks. */
function statusesOf(tenant: FarEyeTenant, payload: Record<string, unknown>): unknown[] {
  const domains = payload.processStatusLogDomainList;
  if (domains === undefined || domains === null) return [];
  if (!Array.isArray(domains)) return invalid(tenant, 'returned invalid statuses');
  const job = payload.eventProcessMasterId;
  return domains.flatMap((domain) => {
    if (!isRecord(domain) || !Array.isArray(domain.processStatusLogDto)) return invalid(tenant, 'returned invalid statuses');
    const logs = domain.processStatusLogDto as unknown[];
    const first = logs[0];
    return typeof job === 'number' && isRecord(first) && typeof first.processMasterId === 'number' && first.processMasterId !== job ? [] : logs;
  });
}

/** Who took a delivered parcel, which the page shows under "Delivered to": a field of the feedback block, itself JSON in a string. */
function receivedBy(payload: Record<string, unknown>): string {
  try {
    const feedback: unknown = typeof payload.feedback === 'string' ? JSON.parse(payload.feedback) : null;
    const name = isRecord(feedback) && typeof feedback.deliverTo === 'string' ? clean(feedback.deliverTo, 120) : '';
    return /\p{L}/u.test(name) && !name.includes('*') ? name : '';
  } catch {
    return '';
  }
}

/**
 * A parcel as FarEye's tracking page reads it, from `get_last_mile_and_status_details`: the statuses
 * of its delivery, each with the number, its wording and its clock in UTC. The statuses keep the
 * reply's UTC clock, to the second.
 *
 * Of the feedback block only who took the parcel is read, not its delivery photos; the remarks and the
 * internal ids are left out. The arrival the page can show, `layoutScreen.eta`, is named as unread until its layout is known.
 */
export function parseFarEye(tenant: FarEyeTenant, payload: unknown, raw: string): CarrierResult {
  const number = tenant.normalize(raw);
  if (!isRecord(payload)) return invalid(tenant, 'returned an unexpected reply');
  const logs = statusesOf(tenant, payload);
  if (logs.length > MAX_ROWS) return invalid(tenant, 'returned too many statuses');
  const rows = logs.map((log, index) => rowOf(tenant, log, index));
  // Every status repeats the number; the search could only lead here for it.
  const asked = normalizeTrackingNumber(number).toUpperCase();
  if (rows.some((row) => row.reference !== asked)) throw new IndeterminateError(tenant.provider, `${tenant.provider} answered for another parcel`);
  if (!rows.length) throw new NoHistoryError(tenant.provider);
  const events = rows.sort((a, b) => b.at - a.at || b.index - a.index).map(({ event }) => event);
  const newest = events[0]!;
  const lead = leadingScan(events, tenant.statusMap);
  const stage = lead?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? receivedBy(payload) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: null,
    ...(stage !== 'delivered' && isRecord(payload.layoutScreen) ? unreadEstimates({ 'layoutScreen.eta': payload.layoutScreen.eta }) : {}),
    ...(signer ? { signed_by: signer } : {}),
    events,
  };
}

export interface FarEyeOptions {
  fetcher?: typeof fetch;
  recorder?: StepRecorder;
  userAgent?: string;
}

/** A merchant's FarEye search: the search for the number, then the statuses of the first page it gives. */
export class FarEyeTracker {
  constructor(readonly tenant: FarEyeTenant, private readonly options: FarEyeOptions = {}) {}

  private async get(url: string, referer: string, signal: AbortSignal, deadline: number): Promise<{ status: number; body: string }> {
    const { provider } = this.tenant;
    const { response, bytes } = await fetchBounded(url, { method: 'GET', signal, headers: {
      Accept: 'application/json, text/plain, */*', Referer: referer, 'User-Agent': userAgentOf(this.options.userAgent),
    } }, { provider, timeoutMs: Math.max(1, Math.floor(deadline - Date.now())), maxBytes: FAREYE_MAX_BYTES, redirect: 'manual',
      fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 400, 403, 404, 410, 503] });
    const { status } = response;
    const body = decodeText(bytes);
    if (status === 403) {
      throw new ChallengeError(provider, isFarEyeBlocked(body) ? `${provider} answered with a browser check` : `${provider} refused the lookup`, { status });
    }
    if (status === 503) {
      if (isFarEyeBlocked(body)) throw new ChallengeError(provider, `${provider} answered with a browser check`, { status });
      throw new MaintenanceError(provider, undefined, { status });
    }
    // The tracker answers a token it does not take with HTTP 400 and no body; the search gave the token.
    if (status === 400) throw new IndeterminateError(provider, `${provider} refused the lookup`, { status });
    // A redirect, or a missing route, is a moved tracker.
    if (status !== 200) throw new TransportError(provider, `${provider} tracking is unavailable`, { status });
    if (!body.trim()) throw new SchemaError(provider, `${provider} returned an empty reply`);
    return { status, body };
  }

  /** The search for the number, then the statuses of the first page it gives, as the tracking page opens it. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { tenant } = this;
    const deadline = Date.now() + timeoutMs;
    const search = await this.get(fareyeSearchUrl(tenant, number), fareyeSearchPage(tenant, number), signal, deadline);
    const token = fareyeToken(tenant, search.body);
    const statuses = await this.get(fareyeStatusesUrl(tenant, token), `${tenant.origin}/universal-tracking?${token}`, signal, deadline);
    return parseFarEye(tenant, fareyeJson(tenant, statuses.body), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = this.tenant.normalize(raw);
    // A read that fails to reach the tracker, or hangs, is sent once more: the first try gets half of the budget.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}
