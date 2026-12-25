/**
 * EcomTracking, the tracking page of the e-commerce portal SmartKargo builds for an airline's parcel
 * service. DeliverDirect, Kart2Door and deliver-e each run the portal on their own host, and
 * `GET <path>?axb=<air waybill>` renders the shipment as HTML, without a session, token or check.
 * Every host reads one SmartKargo backend and answers any firm's air waybills; the waybill's
 * three-letter prefix names the firm, so an adapter refuses a prefix another firm owns.
 */
import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { Element } from 'domhandler';
import { DateTime } from 'luxon';
import type { AdapterFactory, TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { classifyWording } from '../../core/status/wording.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import type { CarrierId } from '../../generated/catalog.js';
import { ecomTrackingStage, statusMap } from './status.js';

/** One firm's portal: the host and the tracking page's path, in the spelling it answers without a redirect. */
export interface EcomTrackingTenant {
  readonly carrier: CarrierId;
  readonly name: string;
  readonly host: string;
  readonly path: string;
}

export interface EcomTrackingOptions { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string }

// A found page is about 85 kB, most of it the portal's menus and forms.
const MAX_BYTES = 1024 * 1024;
const DEFAULT_BUDGET_MS = 20_000;
const MAX_ROWS = 300;
const MAX_KEPT = 100;
// A redirect, or a missing route, is a moved tracking page, never a missing parcel.
const MOVED = [301, 302, 303, 307, 308, 404, 410];
// SmartKargo's air waybill: the firm's three-letter prefix and a serial of 8 to 11 digits.
const NUMBER = /^[A-Z]{3}\d{8,11}$/;
/**
 * The prefixes known to name one firm of the platform. XDL is Delta's DeliverDirect: SmartKargo's
 * specification gives it for DeliverDirect's waybills, and Kart2Door's own tracking form sends XDL
 * numbers to Delta's tracker rather than its own.
 */
const PREFIX_OWNERS: ReadonlyMap<string, Pick<EcomTrackingTenant, 'carrier' | 'name'>> = new Map([
  ['XDL', { carrier: 'deliverdirect', name: 'DeliverDirect' }],
]);
// The table's status cell, "DDL - The Shipment is delivered (DRIVER RELEASE)".
const STATUS = /^([A-Z0-9]{2,8}) - (.+)$/;
// A station is an airport code, alone or with the number of one of its stations (ATL72, PHX01).
const STATION = /^([A-Z]{3})\d{0,3}$/;
// The table's clock: day first with slashes on DeliverDirect, month first with dashes on deliver-e.
const TABLE_CLOCK = /^(\d{2})([/-])(\d{2})\2(\d{4}) (\d{2}):(\d{2})$/;
const LIST_DATE = /^(\d{2})-(\d{2})-(\d{4})$/;
const LIST_TIME = /^(\d{2}):(\d{2})$/;
const LIST_LABEL = /^([A-Z][a-z]{2}) (\d{2}) (\d{2}):(\d{2})$/;
// "Shipment picked up at Goodyear. Estimated delivery date 03-10-2025": month first on every firm's page, as in the list.
const ESTIMATE = /\bEstimated delivery date (\d{2})-(\d{2})-(\d{4})\b/i;
// The estimate stands until an attempt fails, the parcel waits at a desk or the shipment ends.
const SPENT: ReadonlySet<Stage> = new Set<Stage>(['failed_attempt', 'exception', 'ready_for_pickup', 'delivered', 'returned']);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NOT_FOUND = /No tracking records(?: available)?\.?\s*Please review the (?:tracking or order number|Air Waybill or Order Number) you have entered\./i;
const NO_SEARCH = /Please Enter your (?:tracking or order number|Air Waybill or Order Number)/i;
// A firewall's, CDN's or bot check's page in place of the portal's. Its own pages name reCAPTCHA in their forms.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected|403 Forbidden)|_cf_chl_opt|cf-turnstile|challenge-platform|The request is blocked/i;

/** The air waybill as the page takes it: the prefix and serial, without the hyphen a label prints. */
export function ecomTrackingNumber(tenant: EcomTrackingTenant, raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(tenant.carrier, `${tenant.name} tracks air waybills of three letters and 8 to 11 digits`);
  return number;
}

/**
 * The air waybill a firm's adapter looks up: one whose prefix names another firm of the platform is
 * refused before any request, with the reason `other_carrier`. The firm's host would answer it, as
 * every host does, but a shared backend answering a number does not make it that firm's parcel.
 */
export function ecomTrackingOwnNumber(tenant: EcomTrackingTenant, raw: string): string {
  const number = ecomTrackingNumber(tenant, raw);
  const owner = PREFIX_OWNERS.get(number.slice(0, 3));
  if (owner && owner.carrier !== tenant.carrier) {
    throw new InvalidInputError(tenant.carrier, `${number.slice(0, 3)} air waybills are ${owner.name}'s`, { reason: 'other_carrier' });
  }
  return number;
}

/** The tracking page for one air waybill, as the portal's search form opens it. */
export function ecomTrackingUrl(tenant: EcomTrackingTenant, number: string): string {
  return `https://${tenant.host}${tenant.path}?axb=${encodeURIComponent(number)}`;
}

/** The wall clock of a calendar date and time, or undefined when it is not one. Luxon reads it in UTC only to check it. */
function wallClock(year: number, month: number, day: number, hour: number, minute: number): string | undefined {
  const parsed = DateTime.fromObject({ year, month, day, hour, minute }, { zone: 'UTC' });
  return parsed.isValid && parsed.month === month && parsed.day === day && parsed.hour === hour
    ? parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") : undefined;
}

class Page {
  constructor(readonly tenant: EcomTrackingTenant, readonly $: CheerioAPI) {}

  invalid(message: string): never {
    throw new SchemaError(this.tenant.carrier, `${this.tenant.name} returned ${message}`);
  }

  /**
   * The graphic list, newest first: per item a label ("Mar 12 14:31"), the date (mm-dd-yyyy), the
   * time and the wording, with a full stop DeliverDirect's and deliver-e's lists add and the table
   * does not. Only the newest item names its code, on its help button.
   */
  list(pane: Cheerio<Element>): CarrierEvent[] {
    const { $ } = this;
    return pane.find('ul.timeline').first().children('li').toArray().map((item) => {
      const box = $(item).find('.time-box').first();
      const date = LIST_DATE.exec(clean(box.find('span.date').first().text()));
      const time = LIST_TIME.exec(clean(box.find('span').not('.date').first().text()));
      const label = LIST_LABEL.exec(clean($(item).find('p.date-wrapper').first().text()));
      const description = clean(box.find('p.pt-1').first().text(), 300).replace(/\.$/, '');
      if (!date || !time || !label || !description) return this.invalid('an incomplete tracking event');
      const [month, day, year, hour, minute] = [date[1], date[2], date[3], time[1], time[2]].map(Number) as [number, number, number, number, number];
      const local_time = wallClock(year, month, day, hour, minute);
      // The label repeats the date by the month's name, which settles the date's order.
      if (!local_time || label[1] !== MONTHS[month - 1] || Number(label[2]) !== day || `${label[3]}:${label[4]}` !== `${time[1]}:${time[2]}`) {
        return this.invalid('an invalid tracking event date');
      }
      const code = clean(box.find('[data-event-type]').first().attr('data-event-type'), 10).toUpperCase();
      return { local_time, description, ...(/^[A-Z0-9]{2,8}$/.test(code) ? { provider_code: code } : {}) };
    });
  }

  /**
   * The Tabular view, newest first: each event's code and wording, station, flight, pieces and
   * clock. The station names the airport, which becomes the location; the flight, the pieces and
   * their weight, which has no unit, are not read. Kart2Door's page has no table.
   */
  table(pane: Cheerio<Element>): CarrierEvent[] | undefined {
    const { $ } = this;
    const table = pane.find('table#TrackDataTable').first();
    if (!table.length) return undefined;
    const headings = table.find('thead th').toArray().map((cell) => clean($(cell).text()));
    const [status, station, clock] = ['Status', 'Station', 'Event Date/Time'].map((name) => headings.indexOf(name)) as [number, number, number];
    if (status < 0 || station < 0 || clock < 0) return this.invalid('a changed event table');
    const rows = table.find('tbody > tr').toArray();
    if (rows.length > MAX_ROWS) return this.invalid('too many tracking events');
    return rows.map((row) => {
      const cells = $(row).children('td').toArray().map((cell) => clean($(cell).text(), 400));
      const worded = STATUS.exec(cells[status] ?? '');
      const written = TABLE_CLOCK.exec(cells[clock] ?? '');
      if (cells.length !== headings.length || !worded || !written) return this.invalid('an incomplete tracking event');
      const [first, separator, second, year, hour, minute] = written.slice(1) as [string, string, string, string, string, string];
      const [month, day] = separator === '/' ? [second, first] : [first, second];
      const local_time = wallClock(Number(year), Number(month), Number(day), Number(hour), Number(minute))
        ?? this.invalid('an invalid tracking event date');
      const airport = STATION.exec(cells[station]!)?.[1];
      return { local_time, description: worded[2]!, provider_code: worded[1]!, ...(airport ? { location: airport } : {}) };
    });
  }
}

/** The stage of an event, by the map, else by the shared wording rules, with what gave it. */
function staged(event: CarrierEvent): CarrierEvent {
  const mapped = ecomTrackingStage(event.provider_code ?? null, event.description!);
  if (mapped) return { ...event, stage: mapped, stage_source: 'carrier_map' };
  const worded = classifyWording(event.description!, 'in_transit');
  return worded.source === 'none' ? event : { ...event, stage: worded.stage, stage_source: worded.source };
}

/** The day the pick-up's wording estimates, while the parcel is on its way and no later scan has passed it. */
function estimatedDay(events: readonly CarrierEvent[], stage: Stage | undefined): string | null {
  if (stage && SPENT.has(stage)) return null;
  const dated = events.map((event) => ESTIMATE.exec(event.description!)).find(Boolean);
  const day = dated && wallClock(Number(dated[3]), Number(dated[1]), Number(dated[2]), 0, 0)?.slice(0, 10);
  return day && day >= events[0]!.local_time!.slice(0, 10) ? day : null;
}

/**
 * The tracking page for one air waybill. A found shipment has a tab in the left column whose label
 * is the waybill, prefix and serial joined by a hyphen, with its newest code, and a pane holding
 * the graphic list and, on DeliverDirect and deliver-e, the table. The table's rows are read, the
 * list's when there is no table. Both show each event's wall clock at its station, without an
 * offset; the list's dates check the table's day order.
 *
 * A waybill the backend holds nothing for gets the portal's "No tracking records" notice with its
 * request to review the number. The page does not repeat the number then, so not found rests on
 * the request the reader made. The notice without that request (a search without a number), a
 * page that names another waybill, in a tab or a form field, and any page without a shipment or
 * the notice are failures, never a missing parcel.
 */
export function parseEcomTracking(tenant: EcomTrackingTenant, html: string, raw: string): CarrierResult {
  const number = ecomTrackingNumber(tenant, raw);
  const $ = load(html);
  const page = new Page(tenant, $);
  const panel = $('.tracking-outer-panel').first();
  const tabs = panel.find('a[href^="#v-pills-"]').filter((_, tab) => $(tab).find('.title-awb').length > 0);
  if (!tabs.length) {
    const notice = clean(panel.text(), 4000);
    const shown = $('input[name="AwbNumber"], input[name="awbNumber"]').toArray().map((input) => clean($(input).attr('value'), 64))
      .filter(Boolean).map(normalizeTrackingNumber);
    if (shown.some((value) => value !== number)) throw new IndeterminateError(tenant.carrier, `${tenant.name} answered another search`);
    if (panel.find('.tracking-no-data').length) {
      if (NOT_FOUND.test(notice)) throw new NotFoundError(tenant.carrier);
      if (NO_SEARCH.test(notice)) throw new IndeterminateError(tenant.carrier, `${tenant.name} answered without a search`);
    }
    if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(tenant.carrier, `${tenant.name} answered with a browser check`);
    return page.invalid('a page without a shipment or its not-found notice');
  }

  const tab = tabs.toArray().find((element) => normalizeTrackingNumber(clean($(element).find('.title-awb').first().text(), 64)) === number);
  if (!tab) throw new IndeterminateError(tenant.carrier, `${tenant.name} answered for another air waybill`);
  const href = $(tab).attr('href') ?? '';
  const pane = /^#v-pills-[\w-]{1,40}$/.test(href) ? $(`[id="${href.slice(1)}"]`).first() : undefined;
  // A shipment's pane holds the graphic list, empty or not; without it the page has changed.
  if (!pane?.length || !pane.find('ul.timeline').length) return page.invalid('a shipment without its events');
  const listed = page.list(pane);
  const tabled = page.table(pane);
  if (tabled?.length && listed.length) {
    const clocks = new Set(listed.map((event) => event.local_time));
    if (tabled.some((event) => !clocks.has(event.local_time))) return page.invalid('a table and a list that disagree');
  }
  const rows = tabled?.length ? tabled : listed;
  if (rows.length > MAX_ROWS) return page.invalid('too many tracking events');

  const seen = new Set<string>();
  const unique = rows.filter((event) => {
    const key = JSON.stringify([event.local_time, event.provider_code, event.description, event.location]);
    return seen.has(key) ? false : (seen.add(key), true);
  });
  // The page lists the newest first; an oldest-first list is turned round.
  const ordered = unique.length > 1 && unique[0]!.local_time! < unique.at(-1)!.local_time! ? unique.reverse() : unique;
  const events = ordered.map(staged);
  const newest = events[0];
  if (!newest) throw new NoHistoryError(tenant.carrier, `${tenant.name} lists the shipment without events`, { reason: 'listed' });
  const latest = clean($(tab).find('span.text-uppercase').first().text(), 10).toUpperCase();
  const code = newest.provider_code ?? (/^[A-Z0-9]{2,8}$/.test(latest) ? latest : undefined);
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source! } : {}),
    last_status_text: newest.description!,
    ...(code ? { provider_code: code } : {}),
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: estimatedDay(events, stage),
    events: events.slice(0, MAX_KEPT),
    ...(events.length > MAX_KEPT ? { history_truncated: true } : {}),
  };
}

/** One read of the tracking page on the tenant's host. */
export async function readEcomTracking(tenant: EcomTrackingTenant, number: string, options: EcomTrackingOptions,
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { response, bytes } = await fetchBounded(ecomTrackingUrl(tenant, number), { method: 'GET', signal, headers: {
    Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9', 'User-Agent': userAgentOf(options.userAgent),
  } }, { provider: tenant.carrier, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: MAX_BYTES, redirect: 'manual',
    fetcher: options.fetcher, allowHttpStatuses: MOVED });
  signal.throwIfAborted();
  if (MOVED.includes(response.status)) {
    throw new TransportError(tenant.carrier, `${tenant.name} tracking page is unavailable`, { status: response.status });
  }
  return parseEcomTracking(tenant, decodeText(bytes), number);
}

/** A firm's tracking page, read once, and once more after a request fails to reach it or hangs. */
export class EcomTracker {
  constructor(readonly tenant: EcomTrackingTenant, private readonly options: EcomTrackingOptions = {}) {}

  private read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    return readEcomTracking(this.tenant, number, { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = ecomTrackingOwnNumber(this.tenant, raw);
    // The first try gets half of the budget.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

/** The adapter of one firm's portal. No recognition: no detection rule offers these firms, so preflight never asks them. */
export const ecomTrackingAdapter = (tenant: EcomTrackingTenant): AdapterFactory => (environment) => {
  const tracker = new EcomTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};
