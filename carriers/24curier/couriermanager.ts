/**
 * The CourierManager courier platform's guest tracker, `Main?tracking=true` on its shared host
 * (`https://app.couriermanager.eu/cscourier/Main`) or on a courier's own host. The platform tells
 * its couriers apart by `appcont`. One `GET` with the AWB in `awbno` answers server-rendered HTML,
 * without a session, key or browser; the page's form posts the same parameters and gets the same
 * page.
 *
 * Every reply repeats the search form with the AWB in its input. A found shipment adds the
 * platform's status name (`Status curent`), a four-step progress rail, the AWB again
 * (`.awb-number`) and the history: a day heading per date (`23-04-2024`, after a word such as
 * `Astazi` for today), each with rows of a clock (`13:13`) and the courier's wording, oldest first.
 * A reply that repeats the AWB in its form and adds nothing is the platform's answer for an AWB it
 * does not hold. An `appcont` the platform does not know gets its default page, titled
 * `Courier Manager` and without a courier's logo, whatever the AWB.
 */
import { load, type CheerioAPI } from '../../core/transport/html.js';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { furtherAlong } from '../../core/status/progress.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { courierManagerStage, courierManagerStatusStage, isFinalCourierManagerStatus, statusMap } from './status.js';

export interface CourierManagerTenant {
  readonly carrier: string;
  readonly provider: string;
  /** The tracker page: CourierManager's shared `https://app.couriermanager.eu/cscourier/Main`, or the courier's own host's. */
  readonly page: string;
  /** The platform's id for the courier, its `appcont` parameter. */
  readonly appcont: string;
  /**
   * The courier's page keeps the platform's title, `Courier Manager`. Its logo (`logos/uc…`) tells it from the page the
   * platform serves for an `appcont` it does not know, which has none.
   */
  readonly platformTitle?: boolean;
}

export interface CourierManagerOptions { fetcher?: typeof fetch; userAgent?: string }

// A page is a few kilobytes.
const MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
// The page takes any AWB; the platform publishes no layout. Its couriers print letters and digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,40}$/;
// A day heading: the date, after a word for today or yesterday in the courier's language.
const DAY = /^(?:(\D{1,40}?)\s*)?(\d{2})-(\d{2})-(\d{4})$/u;
const CLOCK = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
// The title of the page the platform serves for an `appcont` it does not know.
const PLATFORM_TITLE = 'courier manager';
const CHALLENGE = /<title>\s*(?:Just a moment|Attention Required)|_cf_chl_opt|cf-turnstile|captcha|access denied/i;

/** An AWB on a CourierManager tracker: letters and digits, without spaces. */
export function normalizeCourierManagerNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} AWB numbers are 4 to 40 letters and digits`);
  return number;
}

/** The tracker's address for one AWB, as the courier's own tracking links write it. */
export function courierManagerUrl(number: string, tenant: CourierManagerTenant): string {
  const url = new URL(tenant.page);
  url.search = new URLSearchParams({ tracking: 'true', appcont: tenant.appcont, onlyCodes: 'false', awbno: number }).toString();
  return url.toString();
}

/** A row's wall clock from its day heading and its clock. */
export function courierManagerWallClock(day: string, time: string, provider: string): string {
  const date = DAY.exec(clean(day, 80));
  const clock = CLOCK.exec(clean(time, 20));
  if (!date || !clock) throw new SchemaError(provider, `${provider} returned an invalid row time`);
  const [dayOfMonth, month, year] = [date[2], date[3], date[4]].map(Number) as [number, number, number];
  const [hour, minute, second] = [clock[1], clock[2], clock[3] ?? '0'].map(Number) as [number, number, number];
  const at = new Date(Date.UTC(year, month - 1, dayOfMonth, hour, minute, second));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== dayOfMonth
    || at.getUTCHours() !== hour || at.getUTCMinutes() !== minute || at.getUTCSeconds() !== second) {
    throw new SchemaError(provider, `${provider} returned an invalid row time`);
  }
  return at.toISOString().slice(0, 19);
}

const sameNumber = (value: string, number: string): boolean => normalizeTrackingNumber(clean(value, 64)) === number;

/** The courier's logo in the page's header, which the platform's page for an `appcont` it does not know lacks. */
const courierLogo = ($: CheerioAPI): boolean =>
  $('.navbar-brand img.logo').filter((_, image) => /^logos\/uc\d+\.[a-z]+(?:\?|$)/i.test($(image).attr('src') ?? '')).length === 1;

/** The search form, which names the courier the page answers for and repeats the AWB. */
function searchForm($: CheerioAPI, tenant: CourierManagerTenant): { appcont: string | null; awb: string } {
  const forms = $('form[action]').filter((_, form) => $(form).find('input[name="awbno"]').length === 1);
  if (forms.length !== 1) throw new SchemaError(tenant.provider, `${tenant.provider} answered with a page other than its tracker`);
  const action = forms.attr('action') ?? '';
  const query = new URLSearchParams(action.includes('?') ? action.slice(action.indexOf('?') + 1) : '');
  if (query.get('tracking') !== 'true') throw new SchemaError(tenant.provider, `${tenant.provider} answered with a page other than its tracker`);
  return { appcont: query.get('appcont'), awb: forms.find('input[name="awbno"]').attr('value') ?? '' };
}

interface Row { readonly local_time: string; readonly description: string }

/** The history's rows newest first, each a wall clock and the courier's wording. */
function historyRows($: CheerioAPI, provider: string): Row[] {
  const rows: Row[] = [];
  const days = $('.tracking-div div.mt-3').filter((_, day) => $(day).children('h6').length === 1);
  days.each((_, day) => {
    const heading = textFromHtml($(day).children('h6').html() ?? '', 80);
    $(day).children('div.d-flex').each((__, row) => {
      const description = clean($(row).children('h6').text(), 300);
      if (!description) return;
      if (rows.length >= MAX_ROWS) throw new SchemaError(provider, `${provider} returned an invalid history`);
      rows.push({ local_time: courierManagerWallClock(heading, $(row).children('p').first().text(), provider), description });
    });
  });
  // The page lists the history oldest first; it is reversed before the sort, so rows of one clock
  // keep the courier's order.
  const oldestFirst = rows.length > 1 && rows[0]!.local_time <= rows.at(-1)!.local_time;
  return (oldestFirst ? rows.reverse() : rows).sort((left, right) => right.local_time.localeCompare(left.local_time));
}

/** The platform's status name the page shows beside its label, or '' without one. */
function statusName($: CheerioAPI): string {
  const line = $('.tracking-div > div.mt-4').filter((_, block) => $(block).children('h6.d-inline').length === 2).first();
  return clean(line.children('h6.d-inline').eq(1).text(), 80);
}

function result(rows: readonly Row[], status: string): CarrierResult {
  const seen = new Set<string>();
  const events: CarrierEvent[] = rows.flatMap(({ local_time, description }) => {
    const key = JSON.stringify([local_time, description]);
    if (seen.has(key)) return [];
    seen.add(key);
    const staged = courierManagerStage(description);
    return [{ local_time, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) }];
  });
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  let stage = lead?.stage as Stage | undefined;
  let source = lead?.stage_source ?? 'carrier_map';
  // The status is the platform's own: a delivery, a return or a cancellation it records stands, and
  // it leads when the newest row has no stage or the rows trail it.
  const summary = courierManagerStatusStage(status);
  if (summary && (isFinalCourierManagerStatus(status) || !latest.stage || !stage || furtherAlong(stage, summary))) {
    [stage, source] = [summary, 'carrier_map'];
  }
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}

/** One reply of the tracker for an AWB: its shipment, or no shipment under it. */
export function parseCourierManagerPage(html: string, raw: string, tenant: CourierManagerTenant): CarrierResult {
  const { provider } = tenant;
  const number = normalizeCourierManagerNumber(raw, provider);
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
  // A page cut short could have lost its history.
  if (!/<\/body>/i.test(html)) throw new SchemaError(provider, `${provider} returned an incomplete page`);
  const $ = load(html);
  const form = searchForm($, tenant);
  if (form.appcont !== tenant.appcont) throw new IndeterminateError(provider, `${provider} answered for another courier`);
  if (!sameNumber(form.awb, number)) throw new IndeterminateError(provider, `${provider} answered without the AWB`);

  const shown = $('.awb-number');
  if (!shown.length) {
    if (clean($('title').first().text(), 80).toLowerCase() === PLATFORM_TITLE && !(tenant.platformTitle && courierLogo($))) {
      throw new TransportError(provider, `${provider}'s tracker no longer serves the courier`);
    }
    // The slot above the form is empty in every reply seen; a notice there is not the platform's not-found answer.
    if (clean($('.tracking-div-first-section center').first().text(), 200)) {
      throw new IndeterminateError(provider, `${provider} answered with a notice`);
    }
    throw new NotFoundError(provider, `${provider} has no shipment under this AWB`);
  }
  if (shown.length !== 1) throw new SchemaError(provider, `${provider} returned an invalid shipment`);
  if (!sameNumber(shown.text(), number)) throw new IndeterminateError(provider, `${provider} answered for another shipment`);
  const rows = historyRows($, provider);
  if (!rows.length) throw new NoHistoryError(provider, `${provider} lists the shipment without a history`, { reason: 'listed' });
  return result(rows, statusName($));
}

/** One lookup: the tracker's page for the AWB. */
export async function readCourierManager(number: string, tenant: CourierManagerTenant, options: CourierManagerOptions,
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { provider } = tenant;
  const { response, bytes } = await fetchBounded(courierManagerUrl(number, tenant), { signal, headers: {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'User-Agent': userAgentOf(options.userAgent),
  } }, { provider, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, timeoutMs), redirect: 'manual',
    allowHttpStatuses: [301, 302, 303, 307, 308, 404, 410] });
  signal.throwIfAborted();
  // Anything but HTTP 200 is a moved page or a tracker that is gone.
  if (response.status !== 200) throw new TransportError(provider, `${provider} tracking page is unavailable`, { status: response.status });
  return parseCourierManagerPage(decodeText(bytes, 'utf-8'), number, tenant);
}

const DEFAULT_BUDGET_MS = 15_000;

/** A courier's tracker on the platform, read once, and once more after a request fails to reach it or hangs. */
export class CourierManagerTracker {
  constructor(readonly tenant: CourierManagerTenant, private readonly options: CourierManagerOptions & { recorder?: StepRecorder } = {}) {}

  private read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    return readCourierManager(number, this.tenant, { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeCourierManagerNumber(raw, this.tenant.provider);
    // The first try gets half of the budget.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }

  recognize(number: string, context: TrackingContext = {}) {
    return recognizeFromLookup(() => this.fetch(number, context), () => accepted(() => normalizeCourierManagerNumber(number, this.tenant.provider)));
  }
}

/** The adapter of a courier that tracks its AWBs on its own `appcont` of the platform. */
export const courierManagerAdapter = (tenant: CourierManagerTenant): AdapterFactory => (environment) => {
  const tracker = new CourierManagerTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
