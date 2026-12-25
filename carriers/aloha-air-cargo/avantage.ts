/**
 * The air waybill tracker of the "avantage" WordPress theme that Aloha Air Cargo and Northern Air Cargo share.
 * The tracking page posts `s=&airwaybillnumber=<11 digits>` to the theme's `awb.php`, which asks the airline's
 * cargo system (its `WTX_SERV_ECTSTA` service) and answers with that reply rendered as an HTML table by the
 * theme's `awb.xsl`: the waybill (`DETAIL/AWB-INFO/AWB`), a row per status of `HISTORY/ENTRY/STATUS` that the
 * stylesheet knows (its date `D`, its time `T` as HHMM, its pieces `P`, weight `W` in pounds and station `S`,
 * and for a departure the next station `O`), then the waybill's creation, origin, destination, description and
 * totals. The stylesheet words each status code; the parser reads the code back from that wording.
 *
 * Without a status the table says "Invalid Air Waybill". The service's reply for a waybill it does not hold
 * carries only an error (`ERRCD` P251, "AWB DOES NOT EXIST"), so the table names no waybill: that is not found.
 * A waybill the service holds is named even without a status: no history. Aloha's `awb.php` also writes the
 * service's raw reply into the page with `console.log`; when it does, its error code must be P251.
 *
 * The statuses carry no zone: they are the stations' wall clocks.
 */
import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { Element } from 'domhandler';
import { DateTime } from 'luxon';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { calendarDay } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';

export interface AvantageTenant {
  readonly carrier: string;
  readonly provider: string;
  /** The airline's three-digit IATA prefix, which its waybills begin with. */
  readonly prefix: string;
  /** The airline's site, such as `https://www.alohaaircargo.com`. */
  readonly site: string;
  /** The theme's folder under `/wp-content/themes/`, which holds `awb.php`. */
  readonly theme: string;
  /** The carrier's home zone, which only bounds the year of a date written without one. */
  readonly zone: string;
  readonly statusMap: CarrierStatusMap;
}

export const AVANTAGE_MAX_BYTES = 256 * 1024;
const MAX_ROWS = 300;
// A date without a year is the latest such day up to the day after the read; a leap day needs up to four years back.
const YEARS_BACK = 4;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const CHALLENGE = /cf-chl|cf-turnstile|_Incapsula_Resource|<title>\s*(?:Access Denied|Just a moment|Attention Required)/i;
// The theme's answer when its own request fails, as for an empty number.
const FAILED = /^\s*Something went wrong\s*$/;
const NO_STATUS = 'Invalid Air Waybill';
// The service's code for a waybill it does not hold.
const UNKNOWN_WAYBILL = 'P251';
const AIRPORT = /^[A-Z]{3}$/;

// "02MAR26 08:15 3 piece(s) [120 lb] booked at HNL": the status's date as the service writes it, its time,
// pieces and weight, then what happened. An empty piece count or weight leaves its place blank.
const ROW = /^(?<date>\S(?:.{0,18}?\S)?) (?<hour>\d{2}):(?<minute>\d{2}) (?<wording>(?:(?<pieces>\d{1,6}) )?piece\(s\) \[(?:[\d.,]{0,12}) ?lb\] (?<what>.{1,200}))$/;

/**
 * Each status code's wording as `awb.xsl` writes it after the pieces and weight, with the station `S` and, for
 * a departure, the next station `O`. The stylesheet shows no other code.
 */
const WORDINGS: readonly { code: string; pattern: RegExp }[] = [
  { code: 'BKD', pattern: /^booked at(?: (?<station>.+))?$/ },
  { code: 'RCS', pattern: /^accepted at(?: (?<station>.+))?$/ },
  { code: 'MAN', pattern: /^manifested in(?: (?<station>.+))?$/ },
  { code: 'TRM', pattern: /^transfer manifested in(?: (?<station>.+))?$/ },
  { code: 'DEP', pattern: /^departed from(?: (?<station>.+?))? to(?: .+)?$/ },
  { code: 'FAR', pattern: /^flight arrived to(?: (?<station>.+))?$/ },
  { code: 'RCF', pattern: /^checked in at(?: (?<station>.+))?$/ },
  { code: 'TFD', pattern: /^transferred in(?: (?<station>.+))?$/ },
  { code: 'NFD', pattern: /^customer notified$/ },
  { code: 'DLV', pattern: /^delivered to(?: (?<station>.+))?$/ },
];
// A waybill's statuses in the order they happen, which orders statuses written in the same minute.
const SEQUENCE = new Map(WORDINGS.map(({ code }, index) => [code, index]));

type Wall = Pick<CarrierEvent, 'local_time'>;
interface Row { event: CarrierEvent & { description: string; local_time: string; provider_code: string }; pieces: number | null }

export const avantagePage = (tenant: AvantageTenant): string => `${tenant.site}/shipment-tracking/`;
export const avantageLookup = (tenant: AvantageTenant): string => `${tenant.site}/wp-content/themes/${tenant.theme}/awb.php`;

/** The airline's prefix and an eight-digit serial ending in its first seven digits' remainder by seven; the prefix may be left out. */
export function normalizeAvantageNumber(tenant: AvantageTenant, raw: string): string {
  const compact = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s.-]/g, '') : '';
  const [, serial = ''] = new RegExp(`^(?:${tenant.prefix})?(\\d{8})$`).exec(compact) ?? [];
  if (!serial || !hasMod7CheckDigit(serial)) {
    throw new InvalidInputError(tenant.provider, `${tenant.provider} air waybills are ${tenant.prefix} and eight digits, the last a check digit`);
  }
  return tenant.prefix + serial;
}

// Whitespace, the stylesheet's no-break spaces included, collapses to single spaces.
const text = (value: string, max = 200): string => clean(value, max);

/**
 * A status's date as the service writes it, each layout read whole: 02MAR26, 02MAR2026, 02-Mar-2026 or 02MAR,
 * which is the latest such day up to the day after the read; 2026-03-02, 20260302, or the US 03/02/2026.
 * Anything else is a changed service, not a date to guess.
 */
function readDate(value: string): { year?: number; month: number; day: number } | null {
  let match = /^(\d{1,2})[- ]?([A-Za-z]{3})(?:[- ]?(\d{4}|\d{2}))?$/.exec(value);
  if (match) {
    const month = MONTHS.indexOf(match[2]!.toUpperCase()) + 1;
    if (!month) return null;
    const year = match[3] === undefined ? undefined : match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
    return { ...(year !== undefined && { year }), month, day: Number(match[1]) };
  }
  match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(value);
  if (match && (value.length === 8 || value.length === 10)) return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  match = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})$/.exec(value);
  if (match) return { year: match[3]!.length === 2 ? 2000 + Number(match[3]) : Number(match[3]), month: Number(match[1]), day: Number(match[2]) };
  return null;
}

/** The station's wall clock of a status, checked as a real day and time. */
function wallClock(date: string, hour: string, minute: string, tenant: AvantageTenant, now: number): Wall {
  const parts = readDate(date);
  const clock = `T${hour}:${minute}:00`;
  if (!parts || Number(hour) > 23 || Number(minute) > 59) throw new SchemaError(tenant.provider, `${tenant.provider} returned a status date it cannot read`);
  if (parts.year !== undefined) {
    const day = calendarDay(parts.year, parts.month, parts.day);
    if (!day) throw new SchemaError(tenant.provider, `${tenant.provider} returned an invalid status date`);
    return { local_time: `${day}${clock}` };
  }
  const latest = DateTime.fromMillis(now, { zone: tenant.zone }).plus({ days: 1 }).toFormat("yyyy-MM-dd'T'HH:mm:ss");
  for (let year = Number(latest.slice(0, 4)); year >= Number(latest.slice(0, 4)) - YEARS_BACK; year -= 1) {
    const day = calendarDay(year, parts.month, parts.day);
    if (day && `${day}${clock}` <= latest) return { local_time: `${day}${clock}` };
  }
  throw new SchemaError(tenant.provider, `${tenant.provider} returned an invalid status date`);
}

function readRow(tenant: AvantageTenant, cell: string, now: number): Row {
  const row = ROW.exec(cell)?.groups;
  if (!row) throw new SchemaError(tenant.provider, `${tenant.provider} returned a status it cannot read`);
  const known = WORDINGS.map(({ code, pattern }) => ({ code, match: pattern.exec(row.what!) })).find(({ match }) => match);
  if (!known) throw new SchemaError(tenant.provider, `${tenant.provider} returned a status wording it does not know`);
  const station = text(known.match!.groups?.station ?? '', 60);
  const stage = tenant.statusMap.stage(known.code, '');
  return {
    event: {
      ...wallClock(row.date!, row.hour!, row.minute!, tenant, now) as { local_time: string },
      description: row.wording!, provider_code: known.code,
      ...(station && { location: station }),
      ...(stage && { stage, stage_source: 'carrier_map' }),
    },
    pieces: row.pieces === undefined ? null : Number(row.pieces),
  };
}

/** The table's rows, each with its header and data cells' text. */
function rowsOf($: CheerioAPI, table: Cheerio<Element>): { heads: string[]; cells: string[] }[] {
  return table.find('tr').toArray().map((row) => ({
    heads: $(row).children('th').toArray().map((cell) => text($(cell).text())),
    cells: $(row).children('td').toArray().map((cell) => text($(cell).text(), 400)),
  }));
}

/** The error codes of the service's raw reply, when the page writes it to the console; null when it does not. */
function loggedErrors(body: string): string[] | null {
  const reply = /<script>console\.log\('D result(<RESPONSE[\s\S]{0,200000}?<\/RESPONSE>)'\);<\/script>/.exec(body)?.[1];
  if (!reply) return null;
  const errors = /<SVCERROR>([\s\S]*?)<\/SVCERROR>/.exec(reply)?.[1] ?? '';
  return [...errors.matchAll(/<ERRCD>\s*([^<]{1,20}?)\s*<\/ERRCD>/g)].map((match) => match[1]!);
}

/**
 * The rendered reply of `awb.php` for one waybill, checked against the requested one: its statuses newest first
 * at their stations' wall clocks, staged by the carrier's map of the status codes.
 */
export function parseAvantageReply(tenant: AvantageTenant, body: string, raw: string, now = Date.now()): CarrierResult {
  const { provider } = tenant;
  const number = normalizeAvantageNumber(tenant, raw);
  if (body.length > AVANTAGE_MAX_BYTES) throw new SchemaError(provider, `${provider} returned an oversized reply`);
  if (FAILED.test(body)) throw new TransportError(provider, `${provider} tracker failed to answer`);
  if (CHALLENGE.test(body)) throw new ChallengeError(provider, `${provider} returned a verification page`);
  // The number the page writes to the console is the one it asked the service for.
  const asked = /<script>console\.log\('D AWB Number([^']{0,40})'\);<\/script>/.exec(body)?.[1];
  if (asked !== undefined && asked !== number) throw new IndeterminateError(provider, `${provider} answered for another air waybill`);

  const $ = load(body);
  const table = $('#aac-tracker-table table');
  if (table.length !== 1) throw new SchemaError(provider, `${provider} returned a reply without its tracking table`);
  const rows = rowsOf($, table);
  if (rows.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned too many rows`);
  const waybillRow = rows.findIndex(({ heads }) => heads.length === 1 && heads[0] === 'Waybill');
  const statusRow = rows.findIndex(({ heads }) => heads.length === 1 && heads[0] === 'Status');
  if (waybillRow !== 0 || statusRow !== 1 || rows[0]!.cells.length !== 1 || rows[1]!.cells.length > 1) {
    throw new SchemaError(provider, `${provider} returned a tracking table it cannot read`);
  }
  const shown = rows[0]!.cells[0]!;
  const noStatus = rows[1]!.cells.length === 1;
  if (noStatus && rows[1]!.cells[0] !== NO_STATUS) throw new SchemaError(provider, `${provider} returned a status notice it does not know`);
  // The statuses follow the Status row, up to the waybill's details, whose rows have a header.
  const end = rows.findIndex(({ heads }, index) => index > 1 && heads.length > 0);
  const statusCells = rows.slice(2, end === -1 ? rows.length : end);
  if (statusCells.some(({ cells }) => cells.length !== 1)) throw new SchemaError(provider, `${provider} returned a status row it cannot read`);
  const details = new Map(rows.slice(2).filter(({ heads, cells }) => heads.length === 1 && cells.length === 1)
    .map(({ heads, cells }) => [heads[0]!, cells[0]!]));

  if (!shown) {
    // A reply that names no waybill yet shows statuses or details cannot be bound to the number asked.
    if (!noStatus || statusCells.length || details.size) throw new IndeterminateError(provider, `${provider} answered without naming the air waybill`);
    const errors = loggedErrors(body);
    if (errors && (errors.length !== 1 || errors[0] !== UNKNOWN_WAYBILL)) {
      throw new IndeterminateError(provider, `${provider} could not look the air waybill up${errors.length ? ` (${errors.join(', ')})` : ''}`);
    }
    throw new NotFoundError(provider, `${provider} has no air waybill under this number`);
  }
  const digits = shown.replace(/\D/g, '');
  if (digits !== number && digits !== number.slice(3)) throw new IndeterminateError(provider, `${provider} answered for another air waybill`);
  if (noStatus || !statusCells.length) throw new NoHistoryError(provider, `${provider} lists the air waybill without statuses`, { reason: 'listed' });

  const destination = new Set((details.get('Destination') ?? '').split(/[()]/).map((part) => part.trim()).filter((part) => AIRPORT.test(part)));
  const read = statusCells.map(({ cells }) => readRow(tenant, cells[0]!, now));
  for (const { event } of read) {
    // A delivery at a station other than the waybill's destination is a step on the way.
    if (event.stage === 'delivered' && event.location && AIRPORT.test(event.location) && destination.size && !destination.has(event.location)) {
      event.stage = 'in_transit';
    }
  }
  // Newest first by the stations' clocks; statuses of the same minute in the order they happen.
  const seen = new Set<string>();
  const unique = read.filter(({ event }) => {
    const key = JSON.stringify([event.provider_code, event.local_time, event.description, event.location]);
    return !seen.has(key) && Boolean(seen.add(key));
  }).sort((a, b) => (a.event.local_time < b.event.local_time ? 1 : a.event.local_time > b.event.local_time ? -1
    : SEQUENCE.get(b.event.provider_code)! - SEQUENCE.get(a.event.provider_code)!));

  // A waybill delivered in parts is delivered once its delivered pieces reach its total; until then its latest other stage leads.
  const totals = rows.findIndex(({ heads }) => heads[0] === 'Total Pieces');
  const totalCells = totals === -1 ? [] : rows.slice(totals + 1).filter(({ heads }) => !heads.length);
  const total = totalCells.length === 1 && /^\d{1,6}$/.test(totalCells[0]!.cells[0] ?? '') ? Number(totalCells[0]!.cells[0]) : null;
  // "Gross Weight*", which the stylesheet writes in pounds beside the total pieces.
  const pounds = totalCells.length === 1 && rows[totals]!.heads[1]?.startsWith('Gross Weight') ? /^(\d{1,6}(?:\.\d{1,3})?) ?lb$/.exec(totalCells[0]!.cells[1] ?? '') : null;
  const weight = pounds ? Math.round(Number(pounds[1]) * 0.453_592_37 * 1000) / 1000 : 0;
  const deliveries = unique.filter(({ event }) => event.stage === 'delivered');
  const whole = total === null || deliveries.some(({ pieces }) => pieces === null || pieces >= total)
    || deliveries.reduce((sum, { pieces }) => sum + (pieces ?? 0), 0) >= total;
  const staged = unique.filter(({ event }) => event.stage);
  const current = ((whole ? staged[0] : staged.find(({ event }) => event.stage !== 'delivered')) ?? staged[0] ?? unique[0]!).event;
  const stage = current.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && { current_stage: stage, current_stage_source: 'carrier_map' }),
    last_status_text: current.description,
    provider_code: current.provider_code,
    last_update: null,
    last_update_local: current.local_time,
    expected_delivery: null,
    ...(weight > 0 && { weight_kg: weight }),
    events: unique.map(({ event }) => event),
  };
}

class Tracker {
  constructor(private readonly tenant: AvantageTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** The waybill alone, as the tracking page posts each line of its form. */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { provider } = this.tenant;
    const { response, bytes } = await fetchBounded(avantageLookup(this.tenant), {
      method: 'POST',
      signal,
      headers: { Accept: '*/*', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest',
        Origin: this.tenant.site, Referer: avantagePage(this.tenant), 'User-Agent': userAgentOf(this.options.userAgent) },
      body: new URLSearchParams({ s: '', airwaybillnumber: number }).toString(),
    }, { provider, fetcher: this.options.fetcher, maxBytes: AVANTAGE_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(provider);
    // The script answers every number; a redirect, a refusal or a missing script is a moved tracker, not a missing waybill.
    if (response.status !== 200) throw new TransportError(provider, `${provider} tracker is unavailable`, { status: response.status });
    return parseAvantageReply(this.tenant, decodeText(bytes, 'utf-8'), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeAvantageNumber(this.tenant, raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

/** The adapter of an airline whose site runs the theme's tracker. */
export function avantageAdapter(tenant: AvantageTenant): AdapterFactory {
  return (environment) => {
    const tracker = new Tracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => normalizeAvantageNumber(tenant, number))),
    };
  };
}
