/**
 * The guest tracker of IRIS, a courier software whose pages sign `IRIS-Ubilop`, on each courier's
 * own subdomain of `factapp.es` (`https://<tenant>.factapp.es/IRIS/Seguimiento`), an ASP.NET Web
 * Forms page. One `GET` with the number in `s` runs the search on the server and answers HTML,
 * without a session, key, CAPTCHA or browser. The subdomain alone selects the courier: each tenant
 * keeps its own shipments, and its pages name the courier in their cookie notice (`lblAgencia`).
 *
 * Every reply repeats the search form with the number in its input. A found shipment adds a table
 * (`MainContent_GridView1`) with a row per status, oldest first: the clock (`12/01/2026 9:42:19`),
 * the platform's status code (`EN_REPARTO`), an empty column and the detail, which can be empty.
 * A number the tenant does not hold gets the platform's alert, `Numero de Seguimiento
 * Inexistente`, and no table. The search matches the whole number only.
 */
import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { Element } from 'domhandler';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { irisStage, statusMap } from './status.js';

export interface IrisTenant {
  readonly carrier: string;
  readonly provider: string;
  /** The courier's host on the platform, a subdomain of `factapp.es`. */
  readonly host: string;
  /** The courier's name as its pages show it (`lblAgencia`). */
  readonly agency: string;
}

export interface IrisOptions { fetcher?: typeof fetch; userAgent?: string }

// A page is a few tens of kilobytes.
const MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
// The page takes any number; the platform publishes no layout. Its couriers print letters and digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,40}$/;
const CLOCK = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const INPUT = 'input[name="ctl00$MainContent$txtIdSeguimiento"]';
const NOT_FOUND = /^\s*swal\(\s*'Mensaje'\s*,\s*'Numero de Seguimiento Inexistente'\s*,\s*'error'\s*\);?\s*$/;
const CHALLENGE = /<title>\s*(?:Just a moment|Attention Required)|_cf_chl_opt|cf-turnstile|captcha|access denied/i;
const COLUMNS = { time: 'fecha/hora', code: 'estado del envio', detail: 'detalle estado' } as const;

/** A number on an IRIS tracker: letters and digits, without spaces. */
export function normalizeIrisNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} numbers are 4 to 40 letters and digits`);
  return number;
}

/** The tracker's address for one number, as the courier's tracking links write it. */
export function irisUrl(number: string, tenant: IrisTenant): string {
  const url = new URL(`https://${tenant.host}/IRIS/Seguimiento`);
  url.search = new URLSearchParams({ s: number }).toString();
  return url.toString();
}

/** A row's wall clock, from its day, month, year and clock. */
export function irisWallClock(value: string, provider: string): string {
  const parts = CLOCK.exec(clean(value, 40));
  if (!parts) throw new SchemaError(provider, `${provider} returned an invalid row time`);
  const [day, month, year, hour, minute, second] = [parts[1], parts[2], parts[3], parts[4], parts[5], parts[6] ?? '0'].map(Number) as
    [number, number, number, number, number, number];
  const at = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day
    || at.getUTCHours() !== hour || at.getUTCMinutes() !== minute || at.getUTCSeconds() !== second) {
    throw new SchemaError(provider, `${provider} returned an invalid row time`);
  }
  return at.toISOString().slice(0, 19);
}

const sameNumber = (value: string, number: string): boolean => normalizeTrackingNumber(clean(value, 64)) === number;
const plain = (value: string, maxLength: number): string => clean(value, maxLength).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

interface Row { readonly local_time: string; readonly code: string; readonly detail: string }

/** The table's rows newest first, each a wall clock, a status code and its detail. */
function historyRows($: CheerioAPI, table: Cheerio<Element>, provider: string): Row[] {
  const lines = table.find('tr').toArray();
  const header = $(lines[0]).children('th').toArray().map((cell) => plain($(cell).text(), 80));
  const [time, code, detail] = [COLUMNS.time, COLUMNS.code, COLUMNS.detail].map((name) => header.indexOf(name));
  if (time! < 0 || code! < 0 || detail! < 0) throw new SchemaError(provider, `${provider} returned an invalid history`);
  if (lines.length - 1 > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an invalid history`);
  const rows = lines.slice(1).map((line) => {
    const cells = $(line).children('td').toArray().map((cell) => clean($(cell).text(), 500));
    if (cells.length !== header.length || !cells[code!]) throw new SchemaError(provider, `${provider} returned an invalid row`);
    return { local_time: irisWallClock(cells[time!]!, provider), code: cells[code!]!.slice(0, 80), detail: cells[detail!]! };
  });
  // The page lists the history oldest first; it is reversed before the sort, so rows of one clock
  // keep the courier's order.
  const oldestFirst = rows.length > 1 && rows[0]!.local_time <= rows.at(-1)!.local_time;
  return (oldestFirst ? rows.reverse() : rows).sort((left, right) => right.local_time.localeCompare(left.local_time));
}

function result(rows: readonly Row[]): CarrierResult {
  const seen = new Set<string>();
  const events: CarrierEvent[] = rows.flatMap(({ local_time, code, detail }) => {
    const key = JSON.stringify([local_time, code, detail]);
    if (seen.has(key)) return [];
    seen.add(key);
    const staged = irisStage(code, detail);
    return [{ local_time, description: detail || code.replaceAll('_', ' '), provider_code: code,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) }];
  });
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}

/** One reply of the tracker for a number: its shipment, or no shipment under it. */
export function parseIrisPage(html: string, raw: string, tenant: IrisTenant): CarrierResult {
  const { provider } = tenant;
  const number = normalizeIrisNumber(raw, provider);
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
  // A page cut short could have lost its history.
  if (!/<\/body>/i.test(html)) throw new SchemaError(provider, `${provider} returned an incomplete page`);
  const $ = load(html);
  const input = $(INPUT);
  const agency = $('#lblAgencia');
  if (input.length !== 1 || agency.length !== 1) throw new SchemaError(provider, `${provider} answered with a page other than its tracker`);
  if (plain(agency.text(), 200) !== plain(tenant.agency, 200)) throw new IndeterminateError(provider, `${provider} answered for another courier`);
  if (!sameNumber(input.attr('value') ?? '', number)) throw new IndeterminateError(provider, `${provider} answered without the number`);

  const table = $('#MainContent_GridView1');
  const alerts = $('script:not([src])').toArray().map((script) => $(script).text()).filter((text) => /\bswal\s*\(/.test(text));
  if (alerts.length) {
    if (alerts.length === 1 && !table.length && NOT_FOUND.test(alerts[0]!)) {
      throw new NotFoundError(provider, `${provider} has no shipment under this number`);
    }
    throw new IndeterminateError(provider, `${provider} answered with a notice`);
  }
  if (table.length !== 1) throw new SchemaError(provider, `${provider} answered without a result`);
  const rows = historyRows($, table, provider);
  if (!rows.length) throw new NoHistoryError(provider, `${provider} lists the shipment without a history`, { reason: 'listed' });
  return result(rows);
}

/** One lookup: the tracker's page for the number. */
export async function readIris(number: string, tenant: IrisTenant, options: IrisOptions, signal: AbortSignal,
  timeoutMs: number): Promise<CarrierResult> {
  const { provider } = tenant;
  const { response, bytes } = await fetchBounded(irisUrl(number, tenant), { signal, headers: {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'User-Agent': userAgentOf(options.userAgent),
  } }, { provider, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, timeoutMs), redirect: 'manual',
    allowHttpStatuses: [301, 302, 303, 307, 308, 404, 410] });
  signal.throwIfAborted();
  // Anything but HTTP 200 is a moved page or a tracker that is gone.
  if (response.status !== 200) throw new TransportError(provider, `${provider} tracking page is unavailable`, { status: response.status });
  return parseIrisPage(decodeText(bytes, 'utf-8'), number, tenant);
}

const DEFAULT_BUDGET_MS = 15_000;

/** A courier's tracker on the platform, read once, and once more after a request fails to reach it or hangs. */
export class IrisTracker {
  constructor(readonly tenant: IrisTenant, private readonly options: IrisOptions & { recorder?: StepRecorder } = {}) {}

  private read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    return readIris(number, this.tenant, { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeIrisNumber(raw, this.tenant.provider);
    // The first try gets half of the budget.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }

  recognize(number: string, context: TrackingContext = {}) {
    return recognizeFromLookup(() => this.fetch(number, context), () => accepted(() => normalizeIrisNumber(number, this.tenant.provider)));
  }
}

/** The adapter of a courier that tracks its shipments on its own tenant only. */
export const irisAdapter = (tenant: IrisTenant): AdapterFactory => (environment) => {
  const tracker = new IrisTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => tracker.recognize(number, context),
  };
};
