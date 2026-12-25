/**
 * The guest tracker of e-Courier, a courier dispatch software whose classic pages each courier keeps
 * on its own subdomain of `e-courier.com` (`https://<tenant>.e-courier.com/<tenant>/home/`), an
 * ASP page without a session, key, CAPTCHA or browser. Every page carries a Quick Track form,
 * which posts `Type=BTrack` and the number in `Tracking` to `Wizard_tracking.asp?UserGUID=`.
 *
 * The courier's tracking links open the same page with the number in its address
 * (`Wizard_tracking.asp?UserGUID=&Tracking=<n>`), and a number it holds gets the order's details:
 * a "Tracking Details" table with the clock of each milestone (Ordered, Ready, Dispatched, Picked
 * Up, then Delivered or Due By), a "Shipment Activity" table with a row per event, newest first,
 * and an "Order Information" table that names the order. That address says nothing for a number
 * the courier does not hold, and the search also matches order references, so it can show
 * another order. The form's own answer settles those cases: "No orders found for selected
 * criteria" when nothing matches the number at all. Only details naming the whole number asked
 * are read; any other order, or a list of orders, is left unread.
 */
import { load, type CheerioAPI } from '../../core/transport/html.js';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { calendarDay } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { ecourierStage, statusMap } from './status.js';

/** One courier's tracker on e-Courier. */
export interface EcourierTenant {
  /** The carrier's id. */
  readonly carrier: string;
  /** The carrier's name, as errors give it. */
  readonly provider: string;
  /** The courier's account on the platform: its subdomain of `e-courier.com` and the folder of its pages. */
  readonly account: string;
  /**
   * Further accounts of the same courier, such as a branch's or an older brand's, each with its own
   * orders. They are asked in turn when the account before has no order under the number.
   */
  readonly branches?: readonly string[];
}

export interface EcourierOptions { fetcher?: typeof fetch; userAgent?: string }

// A page is about ten kilobytes; a long history adds a few more.
const MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
// Order numbers are digits for most couriers, with a letter for some; none publishes a length.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,20}$/;
// `10/22/2020 12:51:36 PM`, and `10/18/2020 6:02PM PST` in the milestones.
const CLOCK = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))? ?([AP]M)(?: [A-Z]{2,4})?$/i;
const NOT_FOUND = 'No orders found for selected criteria';
const CHALLENGE = /<title>\s*(?:Just a moment|Attention Required)|_cf_chl_opt|cf-turnstile|challenges\.cloudflare\.com|g-recaptcha|access denied/i;
const MILESTONES = ['Ordered', 'Ready', 'Dispatched', 'Picked Up', 'Delivered'] as const;
const DUE = 'Due By';
const ENDED: ReadonlySet<Stage | undefined> = new Set<Stage>(['delivered', 'returned', 'ready_for_pickup']);

/** An order number on an e-Courier tracker: letters and digits, with a digit. */
export function normalizeEcourierNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} order numbers are 4 to 20 letters and digits, with a digit`);
  return number;
}

/** The courier's tracking page; with a number, the address its tracking links open. */
export function ecourierUrl(tenant: EcourierTenant, number?: string): string {
  const url = new URL(`https://${tenant.account}.e-courier.com/${tenant.account}/home/Wizard_tracking.asp`);
  url.search = number === undefined ? 'UserGUID=' : `UserGUID=&Tracking=${encodeURIComponent(number)}`;
  return url.toString();
}

/** A clock of the page as a wall clock: the courier's own time, whose zone the page does not give as an offset. */
export function ecourierWallClock(value: string, provider: string): string {
  const parts = CLOCK.exec(clean(value, 40));
  if (!parts) throw new SchemaError(provider, `${provider} returned an invalid time`);
  const [month, day, year, hour12, minute, second] = [parts[1], parts[2], parts[3], parts[4], parts[5], parts[6] ?? '0'].map(Number) as
    [number, number, number, number, number, number];
  if (hour12 < 1 || hour12 > 12) throw new SchemaError(provider, `${provider} returned an invalid time`);
  const hour = (hour12 % 12) + (parts[7]!.toUpperCase() === 'PM' ? 12 : 0);
  const at = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day
    || at.getUTCMinutes() !== minute || at.getUTCSeconds() !== second) {
    throw new SchemaError(provider, `${provider} returned an invalid time`);
  }
  return at.toISOString().slice(0, 19);
}

const text = ($: CheerioAPI, element: Parameters<CheerioAPI>[0], maxLength: number): string =>
  clean($(element).text().replaceAll(' ', ' '), maxLength);

/** The table under a heading of the page: its rows after the heading's, as cell texts. */
function section($: CheerioAPI, heading: string, provider: string): string[][] | null {
  const titles = $('table tr td b').toArray().filter((cell) => text($, cell, 80) === heading);
  if (titles.length > 1) throw new SchemaError(provider, `${provider} returned more than one ${heading}`);
  if (!titles.length) return null;
  const rows = $(titles[0]).closest('tr').nextAll('tr').toArray()
    .map((row) => $(row).children('td').toArray().map((cell) => text($, cell, 500)));
  if (rows.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an invalid ${heading}`);
  return rows;
}

interface Row { readonly local_time: string; readonly wording: string; readonly note?: string }

/** The activity rows, each a clock and the event's name, newest first. */
function activity(rows: readonly string[][], provider: string): Row[] {
  const [header, ...lines] = rows;
  if (!header || header.join('|') !== 'Event Recorded Time|Event|Note') throw new SchemaError(provider, `${provider} returned an invalid activity`);
  return lines.map((cells) => {
    if (cells.length !== 3 || !cells[1]) throw new SchemaError(provider, `${provider} returned an invalid activity row`);
    // The note holds staff numbers and manifests, and says where a proof of delivery was left.
    return { local_time: ecourierWallClock(cells[0]!, provider), wording: cells[1].slice(0, 80), note: cells[2]! };
  });
}

/** The milestones the order has reached, each a clock and the milestone's name. */
function milestones(rows: readonly string[][], provider: string): Row[] {
  const [header, clocks] = rows;
  if (!header || !clocks || header.length !== clocks.length) throw new SchemaError(provider, `${provider} returned invalid tracking details`);
  return header.flatMap((name, index) => {
    // "Due By" is a promised time, not a milestone reached: `dueDay` reads it.
    if (!(MILESTONES as readonly string[]).includes(name)) return [];
    const clock = clocks[index]!.replace(/\s+/g, ' ').trim();
    return clock ? [{ local_time: ecourierWallClock(clock, provider), wording: name }] : [];
  });
}

/** The day of "Due By", which stands in the place of Delivered while the order is on its way; a value that is no clock gives none. */
function dueDay(details: readonly string[][] | null): string | null {
  const [header, clocks] = details ?? [];
  const parts = CLOCK.exec(clean(clocks?.[header?.indexOf(DUE) ?? -1], 40));
  return parts ? calendarDay(Number(parts[3]), Number(parts[1]), Number(parts[2])) : null;
}

/** What the order's own table adds: who signed, where it goes, its service and weight in pounds. */
function facts(order: readonly string[][], rows: readonly Row[], stage: Stage | undefined): Partial<CarrierResult> {
  const value = (label: string, max: number) => clean(order.find((cells) => cells.length === 2 && cells[0] === label)?.[1], max);
  const signer = value('Signed By', 80);
  const town = [value('Delivery City', 80), value('Delivery State', 40)].filter(Boolean).join(', ');
  const service = value('Service', 80);
  const pounds = Number(/^(\d{1,5}(?:\.\d+)?) ?lbs?\.?$/i.exec(value('Weight', 40))?.[1] ?? 0);
  // "Left At Door Res. (1)": a proof without a signature says where the parcel was left.
  const left = rows.map((row) => row.note ?? '').find((note) => /^left\b/i.test(note))?.replace(/\s*\(\d+\)$/, '');
  return {
    // A signature kept as an image leaves a count, not a name.
    ...(stage === 'delivered' && /\p{L}{2}/u.test(signer) ? { signed_by: signer } : {}),
    ...(stage === 'delivered' && left ? { delivery_note: clean(left, 200) } : {}),
    ...(town ? { receiver_address: town } : {}),
    ...(service ? { service_name: service } : {}),
    ...(pounds > 0 ? { weight_kg: Math.round(pounds * 453.59237) / 1000 } : {}),
  };
}

function result(rows: readonly Row[], order: readonly string[][], due: string | null): CarrierResult {
  const seen = new Set<string>();
  const events: CarrierEvent[] = [...rows]
    .sort((left, right) => right.local_time.localeCompare(left.local_time))
    .flatMap(({ local_time, wording }) => {
      const key = `${local_time}|${wording}`;
      if (seen.has(key)) return [];
      seen.add(key);
      const staged = ecourierStage(wording);
      return [{ local_time, description: wording, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) }];
    });
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    // Events of one clock keep the page's order, which can put a signature ahead of the delivery it records.
    last_status_text: (lead && lead.local_time === latest.local_time ? lead : latest).description!,
    last_update: null,
    last_update_local: latest.local_time!,
    // A day the newest scan has passed is no plan any more.
    expected_delivery: due && !ENDED.has(stage) && due >= latest.local_time!.slice(0, 10) ? due : null,
    ...facts(order, rows, stage),
    events,
  };
}

/** What a tracker page says of a number. */
export type EcourierPage =
  | { readonly kind: 'order'; readonly result: CarrierResult }
  | { readonly kind: 'other_order' }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'silent' };

/** One page of a courier's tracker: the order under the number, another order, no order, or nothing said. */
export function readEcourierPage(html: string, raw: string, tenant: EcourierTenant): EcourierPage {
  const { provider } = tenant;
  const number = normalizeEcourierNumber(raw, provider);
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
  // A page cut short could have lost its history.
  if (!/<\/html>/i.test(html)) throw new SchemaError(provider, `${provider} returned an incomplete page`);
  const $ = load(html);
  if ($('form input[name="Type"][value="BTrack"]').length !== 1 || !/Powered by e-Courier/i.test($('body').text())) {
    throw new SchemaError(provider, `${provider} answered with a page other than its tracker`);
  }
  const body = clean($('body').text().replaceAll(' ', ' '), 200_000);
  const order = section($, 'Order Information', provider);
  if (!order) {
    if (section($, 'Tracking Details', provider) || section($, 'Shipment Activity', provider)) {
      throw new SchemaError(provider, `${provider} returned details without the order`);
    }
    return body.includes(NOT_FOUND) ? { kind: 'not_found' } : { kind: 'silent' };
  }
  const named = order.filter((cells) => cells[0] === 'Order Number');
  if (named.length !== 1 || named[0]!.length !== 2) throw new SchemaError(provider, `${provider} returned an order without its number`);
  if (normalizeTrackingNumber(named[0]![1]!) !== number) return { kind: 'other_order' };

  const details = section($, 'Tracking Details', provider);
  const shipment = section($, 'Shipment Activity', provider);
  const rows = shipment && shipment.length > 1 ? activity(shipment, provider) : details ? milestones(details, provider) : [];
  if (!rows.length) throw new NoHistoryError(provider, `${provider} lists the order without a history`, { reason: 'listed' });
  return { kind: 'order', result: result(rows, order, dueDay(details)) };
}

async function fetchPage(url: string, tenant: EcourierTenant, options: EcourierOptions, signal: AbortSignal, timeoutMs: number,
  form?: string): Promise<string> {
  const { provider } = tenant;
  const { response, bytes } = await fetchBounded(url, {
    signal, method: form === undefined ? 'GET' : 'POST',
    headers: {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'User-Agent': userAgentOf(options.userAgent),
      ...(form === undefined ? {} : { 'Content-Type': 'application/x-www-form-urlencoded' }),
    },
    ...(form === undefined ? {} : { body: form }),
  }, { provider, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, timeoutMs), redirect: 'manual',
    allowHttpStatuses: [301, 302, 303, 307, 308, 404, 410, 500] });
  signal.throwIfAborted();
  // Anything but HTTP 200 is a moved page, a tracker that is gone or a broken account.
  if (response.status !== 200) throw new TransportError(provider, `${provider} tracking page is unavailable`, { status: response.status });
  return decodeText(bytes, 'windows-1252');
}

/**
 * One account's answer: the page the courier's tracking links open, then, when it shows no order
 * under the number, the Quick Track form's answer.
 */
async function lookUp(number: string, tenant: EcourierTenant, options: EcourierOptions, signal: AbortSignal,
  deadline: number): Promise<EcourierPage> {
  const linked = readEcourierPage(await fetchPage(ecourierUrl(tenant, number), tenant, options, signal, deadline - Date.now()),
    number, tenant);
  if (linked.kind === 'order') return linked;
  const form = new URLSearchParams({ Type: 'BTrack', Tracking: number }).toString();
  const answered = readEcourierPage(await fetchPage(ecourierUrl(tenant), tenant, options, signal, deadline - Date.now(), form),
    number, tenant);
  if (answered.kind === 'order' || answered.kind === 'not_found') return answered;
  return answered.kind === 'other_order' || linked.kind === 'other_order' ? { kind: 'other_order' } : { kind: 'silent' };
}

/**
 * One lookup, account after account: the order under the number from the first account that has
 * it, not found only when every account's form finds nothing under the number.
 */
export async function readEcourier(number: string, tenant: EcourierTenant, options: EcourierOptions, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { provider } = tenant;
  const deadline = Date.now() + timeoutMs;
  const unread = new Set<EcourierPage['kind']>();
  for (const account of [tenant.account, ...(tenant.branches ?? [])]) {
    const answer = await lookUp(number, { ...tenant, account }, options, signal, deadline);
    if (answer.kind === 'order') return answer.result;
    unread.add(answer.kind);
  }
  if (unread.has('other_order')) throw new IndeterminateError(provider, `${provider} showed another order for this number`);
  if (unread.has('silent')) throw new IndeterminateError(provider, `${provider} answered without a result`);
  throw new NotFoundError(provider, `${provider} has no order under this number`);
}

const DEFAULT_BUDGET_MS = 20_000;

/** A courier's tracker on e-Courier, read once, and once more after a request fails to reach it or hangs. */
export class EcourierTracker {
  constructor(readonly tenant: EcourierTenant, private readonly options: EcourierOptions & { recorder?: StepRecorder } = {}) {}

  private read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    return readEcourier(number, this.tenant, { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeEcourierNumber(raw, this.tenant.provider);
    // The first try gets half of the budget.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }

  recognize(number: string, context: TrackingContext = {}) {
    return recognizeFromLookup(() => this.fetch(number, context), () => accepted(() => normalizeEcourierNumber(number, this.tenant.provider)));
  }
}

/** The adapter of a courier that tracks its orders on its own e-Courier account. */
export const ecourierAdapter = (tenant: EcourierTenant): AdapterFactory => (environment) => {
  const tracker = new EcourierTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
