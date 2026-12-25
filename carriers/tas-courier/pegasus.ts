import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { Element } from 'domhandler';
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, MaintenanceError, SchemaError, TransportError, UpstreamHttpError,
  UpstreamNetworkError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';

/** One courier's voucher search on Pegasus Hermes, the Greek courier software behind it. */
export interface PegasusTenant {
  /** The carrier's id. */
  readonly carrier: string;
  /** The carrier's name, as errors give it. */
  readonly provider: string;
  /** The site the software runs under, `https://` and the host. */
  readonly origin: string;
  /** The list's column titles: the voucher's and its status's. */
  readonly columns: { readonly voucher: string; readonly status: string };
  /** A column with a delivery estimate the adapter does not read yet, and the name `unread_estimates` gives it. */
  readonly estimate?: { readonly column: string; readonly field: string };
  /** The courier's vouchers, as `normalizeTrackingNumber` writes them. */
  readonly number: RegExp;
  /** What the courier's vouchers look like, for the error a malformed one gets. */
  readonly numberHint: string;
  /** The voucher as the search is asked it, when the courier writes it otherwise. */
  readonly query?: (number: string) => string;
  /** A status's stage: the courier's map, else the shared wording rules. */
  readonly stage: (wording: string) => ClassifiedWording | null;
  /** The status map whose leading scan decides the stage. */
  readonly statusMap: CarrierStatusMap;
}

// A voucher's list with its history is a few kilobytes; a site's whole page is about forty.
export const PEGASUS_MAX_BYTES = 512 * 1024;
// A voucher other couriers' lists show: letters and digits, with a digit.
export const PEGASUS_VOUCHER = /^(?=[A-Z]*\d)[A-Z0-9]{5,24}$/;

// The site's page, which the list's address serves instead of the list without the search's session.
const SITE_PAGE = /<html|404 Error Page not Found/i;
// Firewall and bot-check pages that could stand in for the list.
const BLOCK = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected|403 Forbidden)|_cf_chl_opt|cf-turnstile|challenge-platform|captcha/i;
const DAY = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
// The titles of the software's columns that name people. A courier's list shows some of them, or none.
const SENDER = 'Αποστολέας';
const RECIPIENT = 'Παραλήπτης';
const DELIVERED_BY = 'Υπεύθυνος παράδοσης';
const MAX_VOUCHERS = 20;
const MAX_EVENTS = 200;
const REDIRECTS = [301, 302, 303, 307, 308];
const DEFAULT_BUDGET_MS = 20_000;
// PHP's session cookie, which the voucher list reads the search from.
const SESSION_COOKIE = /^PHPSESSID=[A-Za-z0-9,-]{1,128}/;

/** The search page, which opens the session the list reads. */
export function pegasusSearchUrl(tenant: PegasusTenant): string {
  return `${tenant.origin}/pegasus/courier04/search00.php`;
}

/** The voucher list the search page loads into itself. */
export function pegasusResultUrl(tenant: PegasusTenant): string {
  return `${tenant.origin}/pegasus/courier04/result.php`;
}

/** A voucher in the courier's form; anything else is not one it issues. */
export function normalizePegasusNumber(tenant: PegasusTenant, raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 40 ? normalizeTrackingNumber(raw) : '';
  if (!tenant.number.test(number)) throw new InvalidInputError(tenant.carrier, `${tenant.provider} vouchers are ${tenant.numberHint}`);
  return number;
}

/** The voucher as the search is asked it. */
export function pegasusQueryNumber(tenant: PegasusTenant, raw: string): string {
  const number = normalizePegasusNumber(tenant, raw);
  return tenant.query ? tenant.query(number) : number;
}

/** A firewall or bot-check page in place of the list. */
export function isPegasusBlocked(html: string): boolean {
  return BLOCK.test(html.slice(0, 64_000));
}

/** A row's `DD/MM/YYYY` day and `HH:MM` time as a wall clock: the reply names no zone. */
function wallClock(tenant: PegasusTenant, day: string, time: string): string {
  const date = DAY.exec(day);
  const clock = TIME.exec(time);
  const iso = date && clock ? calendarDay(Number(date[3]), Number(date[2]), Number(date[1])) : null;
  if (!iso || Number(date![3]) < 2000) throw new SchemaError(tenant.carrier, `${tenant.provider} returned an invalid status time`);
  return `${iso}T${clock![1]}:${clock![2]}:${clock![3] ?? '00'}`;
}

/** The text of a voucher row's cell by its title. */
function cell($: CheerioAPI, row: Cheerio<Element>, title: string): string {
  return clean(row.children('td').filter((_, element) => clean($(element).attr('title') ?? '', 120) === title).first().text(), 200);
}

/** A column's title without its accents and case: one courier writes its titles in capitals. */
const plainTitle = (title: string): string => title.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();

/** The name in a voucher row's cell, or none where the courier's list has no such column or nobody is named in it. */
function person($: CheerioAPI, row: Cheerio<Element>, title: string): string {
  const name = clean(row.children('td').filter((_, element) => plainTitle(clean($(element).attr('title') ?? '', 120)) === plainTitle(title)).first().text(), 120);
  return /\p{L}/u.test(name) ? name : '';
}

/**
 * The list `result.php?add_event=1&r18p01=<voucher>&having=1` gives a Pegasus Hermes voucher search.
 * Each voucher found has a row of cells titled by their columns, which each courier chooses: the
 * voucher and its status always, then such columns as the order number, the partner's voucher when
 * another courier delivers, the sender, the recipient, the person who delivered and the delivery's day.
 * The row the history opens from follows, with the voucher's statuses oldest first, each with its
 * time and day. A voucher the search does not find gets the column headings alone.
 *
 * The row must name the whole voucher asked. The partner's voucher is left out, as it does not say
 * which courier issued it, and the delivery's day and time repeat the delivery status.
 */
export function parsePegasusList(tenant: PegasusTenant, html: string, raw: string): CarrierResult {
  const { carrier, provider, columns } = tenant;
  const invalid = (message: string): never => { throw new SchemaError(carrier, message); };
  const number = normalizePegasusNumber(tenant, raw);
  const $ = load(html);
  const list = $('form#voucher_browse_list');
  if (!list.length) {
    if (isPegasusBlocked(html)) throw new ChallengeError(carrier, `${provider} answered with a browser check`);
    if (SITE_PAGE.test(html)) throw new IndeterminateError(carrier, `${provider} did not keep the search session`, { reason: 'session_rejected' });
    return invalid(`${provider} returned an unexpected page`);
  }
  const headings = list.find('td.browse_title').map((_, element) => clean($(element).text(), 80)).get();
  if (!headings.includes(columns.voucher) || !headings.includes(columns.status)) return invalid(`${provider} voucher list layout changed`);
  const rows = list.find('tr').filter((_, element) => $(element).children('td').filter((__, td) => clean($(td).attr('title') ?? '', 120) === columns.voucher).length > 0);
  if (rows.length > MAX_VOUCHERS) return invalid(`${provider} returned too many vouchers`);
  if (!rows.length) {
    // The search answers an unknown voucher with an empty list; it does not say no voucher exists.
    throw new IndeterminateError(carrier, `${provider} lists no voucher under the number`, { reason: 'portal_not_found' });
  }
  const own = rows.filter((_, element) => normalizeTrackingNumber(cell($, $(element), columns.voucher)) === number);
  if (!own.length) throw new IndeterminateError(carrier, `${provider} answered for another voucher`);
  if (own.length > 1) throw new IndeterminateError(carrier, `${provider} lists the voucher more than once`, { reason: 'several_parcels' });
  const row = own.first();
  const status = cell($, row, columns.status);
  const { estimate } = tenant;

  // The history row follows the voucher's row.
  const next = row.next('tr');
  const history = next.hasClass('vchHistData') ? next : $([]);
  const items = history.find('dl dd');
  if (items.length > MAX_EVENTS) return invalid(`${provider} returned too many statuses`);
  const oldestFirst: CarrierEvent[] = items.map((_, element) => {
    const item = $(element);
    const description = clean(item.children('span.statdesc').text(), 200) || invalid(`${provider} returned a status without its wording`);
    const local = wallClock(tenant, clean(item.children('span.date').text(), 20), clean(item.children('span.time').text(), 20));
    const staged = tenant.stage(description);
    return { local_time: local, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
  }).get();
  const events = oldestFirst.reverse();
  const recipient = person($, row, RECIPIENT);
  const sender = person($, row, SENDER);
  const facts = { ...unreadEstimates(estimate ? { [estimate.field]: cell($, row, estimate.column) } : {}),
    ...(recipient ? { receiver_name: recipient } : {}), ...(sender ? { sender_name: sender } : {}) };
  // The row names who delivered the parcel.
  const handover = (stage: Stage | undefined): Pick<CarrierResult, 'courier_name'> => {
    const courier = stage === 'delivered' ? person($, row, DELIVERED_BY) : '';
    return courier ? { courier_name: courier } : {};
  };
  const newest = events[0];
  if (!newest) {
    // A voucher without history stands on its status.
    if (!status) return invalid(`${provider} listed the voucher without a status`);
    const summary = tenant.stage(status);
    return {
      status: summary ? languageStageStatus(summary.stage) : 'unknown',
      ...(summary ? { current_stage: summary.stage, current_stage_source: summary.source } : {}),
      last_status_text: status, last_update: null, expected_delivery: null, ...facts, ...handover(summary?.stage), summary_only: true, events: [],
    };
  }
  const lead = leadingScan(events, tenant.statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time!,
    expected_delivery: null,
    ...facts,
    ...handover(stage),
    events,
  };
}

/**
 * The same failure without the request and response details fetchBounded attaches: they hold the
 * session cookie.
 */
function withoutSession(error: unknown): unknown {
  if (error instanceof UpstreamHttpError) return new UpstreamHttpError(error.provider, error.status, error.retryAfterMs);
  if (error instanceof UpstreamNetworkError) return new UpstreamNetworkError(error.provider, error.cause);
  return error;
}

export interface PegasusOptions {
  fetcher?: typeof fetch;
  recorder?: StepRecorder;
  userAgent?: string;
}

export class PegasusTracker {
  constructor(readonly tenant: PegasusTenant, private readonly options: PegasusOptions = {}) {}

  /**
   * The voucher search's two requests: its page, which opens a session, then the list the page
   * loads into itself, in that session. No token or CAPTCHA.
   */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { tenant } = this;
    const { carrier, provider } = tenant;
    const deadline = performance.now() + timeoutMs;
    const left = () => Math.max(1, Math.floor(deadline - performance.now()));
    const voucher = pegasusQueryNumber(tenant, number);
    const page = `${pegasusSearchUrl(tenant)}?${new URLSearchParams({ pcode: 'SEARCHVOUCHER', r18p01: voucher })}`;
    const get = (url: string, headers: Record<string, string>) => fetchBounded(url, { method: 'GET', signal, headers: {
      'User-Agent': userAgentOf(this.options.userAgent), 'Accept-Language': 'el', ...headers,
    } }, { provider: carrier, timeoutMs: left(), maxBytes: PEGASUS_MAX_BYTES, redirect: 'manual', fetcher: this.options.fetcher,
      allowHttpStatuses: [...REDIRECTS, 403, 404, 410, 503] });
    const answered = (response: Response, body: string, what: string) => {
      const { status } = response;
      if (status === 403) {
        if (isPegasusBlocked(body)) throw new ChallengeError(carrier, `${provider} answered with a browser check`, { status });
        throw new ChallengeError(carrier, `${provider} refused its ${what}`, { status });
      }
      if (status === 503) throw new MaintenanceError(carrier, undefined, { status });
      if (status !== 200) throw new TransportError(carrier, `${provider}'s ${what} is unavailable`, { status });
    };
    try {
      const search = await get(page, { Accept: 'text/html,application/xhtml+xml' });
      answered(search.response, decodeText(search.bytes), 'voucher search');
      const session = search.response.headers.getSetCookie().map((cookie) => SESSION_COOKIE.exec(cookie)?.[0]).find(Boolean);
      if (!session) throw new IndeterminateError(carrier, `${provider} did not open a search session`, { reason: 'session_rejected' });
      signal.throwIfAborted();
      const list = await get(`${pegasusResultUrl(tenant)}?${new URLSearchParams({ add_event: '1', r18p01: voucher, having: '1' })}`, {
        Accept: 'text/html, */*; q=0.01', 'X-Requested-With': 'XMLHttpRequest', Cookie: session, Referer: page });
      const body = decodeText(list.bytes);
      answered(list.response, body, 'voucher list');
      return parsePegasusList(tenant, body, number);
    } catch (error) {
      throw withoutSession(error);
    }
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizePegasusNumber(this.tenant, raw);
    // A read that fails to reach the tracker, or hangs, is sent once more: the first try gets half
    // of the budget. An HTTP status or a reply is never sent again.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

/**
 * A courier's adapter on its Pegasus Hermes voucher search. No recognition: the search's empty list
 * does not say a voucher is unknown, and no detection rule offers these couriers for a number.
 */
export const pegasusAdapter = (tenant: PegasusTenant): AdapterFactory => (environment) => {
  const tracker = new PegasusTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
