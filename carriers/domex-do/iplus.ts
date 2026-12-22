/**
 * The public status page of iPlus, a Dominican courier ERP. Each courier has its own tenant, whose
 * `lg-es/ut/Estatus.aspx?id=<number>` page needs no session, key or CAPTCHA. It shows the number it
 * found (`#cphCuerpo_lRecepcion`) over its dated scans, newest first, or the notice `Tracking inválido`
 * in the form for a number it does not hold. Each scan has a wording, a date and a wall clock without an
 * offset, and most a branch or warehouse. The page takes a shop's tracking number too, and can then show
 * the courier's own number it was received under. This module holds the reader the tenants share and the
 * adapter of tenants without a number layout of their own.
 */
import { load } from '../../core/transport/html.js';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, statusGapNote, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { zonedTime } from '../../core/time/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';

/** One courier's iPlus tenant. */
export interface IplusTenant {
  /** The catalog id. */
  readonly id: string;
  /** What errors and messages name. */
  readonly provider: string;
  /** The tenant's status page, without its query. */
  readonly url: string;
  readonly statusMap: CarrierStatusMap;
  /**
   * The tenant's own number check, when its numbers have a known layout. The adapter then asks only its own
   * numbers, so a page for another number is a changed page; otherwise it is a shop's number the page
   * resolved to the courier's own, which leaves the answer open.
   */
  readonly guide?: (raw: string) => string;
}

export const IPLUS_MAX_BYTES = 512_000;
// Domex prints a scan's clock to the minute, BM Cargo to the second.
const CLOCKS = ['yyyy.MM.dd hh:mm a', 'yyyy.MM.dd hh:mm:ss a'];
// Letters, digits and hyphens, which the page's form repeats as sent: it encodes anything else.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{4,38}[A-Z0-9]$/;
const CHALLENGE = /_cf_chl_opt|cf-challenge|cf-error-details|<title>\s*(?:Just a moment|Attention Required|Access Denied)/i;
const REDIRECTS = [301, 302, 303, 307, 308];

export { IPLUS_STATUS_MAP, iplusStatusMap } from './iplusStatus.js';

/** A number as the page takes one: upper case, without spaces. */
export function iplusNumber(tenant: Pick<IplusTenant, 'provider'>, raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.trim().toUpperCase().replace(/\s+/g, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(tenant.provider, `${tenant.provider} numbers are 6 to 40 letters, digits and hyphens`);
  return number;
}

/** The status page for one number. */
export function iplusUrl(tenant: IplusTenant, number: string): string {
  return `${tenant.url}?${new URLSearchParams({ id: number })}`;
}

/** A scan's stage: the tenant's map, else the shared wording rules for a wording the map does not leave out on purpose. */
function scanStage(map: CarrierStatusMap, description: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const stage = map.stage(null, description);
  if (stage) return { stage, stage_source: 'carrier_map' };
  if (statusGapNote(map, null, normalizeStatusWording(description)) !== undefined) return {};
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source };
}

/** The status page for `number`, which the adapter asked for as it is. */
export function parseIplus(tenant: IplusTenant, html: string, number: string): CarrierResult {
  const { provider, statusMap } = tenant;
  if (CHALLENGE.test(html)) throw new ChallengeError(provider);
  const $ = load(html);
  const form = $('#frmDatos');
  const notice = clean($('#cphInfo_lInfo').text(), 120);
  const summary = $('#divEstatus');
  if (summary.length === 0 && form.attr('action') === `./Estatus.aspx?id=${number}`) {
    if (/^tracking inv[aá]lido$/i.test(notice)) throw new NotFoundError(provider);
    if (!notice && $('#pFiltro #cphCuerpo_tbTracking_I').length === 1) {
      throw new IndeterminateError(provider, `${provider} returned its empty tracking form`);
    }
  }
  const label = summary.find('#cphCuerpo_lRecepcion');
  const shown = label.text().trim();
  if (summary.length !== 1 || label.length !== 1 || !shown) throw new SchemaError(provider, `${provider} did not identify the requested number`);
  if (shown !== number) {
    if (tenant.guide) throw new SchemaError(provider, `${provider} did not identify the requested number`);
    throw new IndeterminateError(provider, `${provider} answered for another number`);
  }

  const table = summary.find('#cphCuerpo_gvEstatus');
  const rows = table.find('tr[id^="cphCuerpo_gvEstatus_DXDataRow"]').toArray();
  if (table.length !== 1 || rows.length > 1000) throw new SchemaError(provider, `${provider} returned an unreadable history`);
  if (rows.length === 0) throw new NoHistoryError(provider, undefined, { reason: 'listed' });

  const events = rows.map((row): CarrierEvent => {
    const lines = $(row).children('td').first().children('div');
    const description = clean(lines.first().text(), 180);
    const [date, time, location] = lines.eq(1).text().split('|').map(part => clean(part, 180));
    // UTC only validates the digits: the scans come from sites abroad and at home without an offset.
    const clock = date && time ? CLOCKS.map(format => zonedTime(`${date} ${time}`, format, 'UTC', { locale: 'en' })).find(Boolean) : null;
    if (!description || !clock) throw new SchemaError(provider, `${provider} returned an incomplete scan`);
    return {
      local_time: clock.iso.slice(0, 19),
      description,
      ...(location ? { location } : {}),
      ...scanStage(statusMap, description),
    };
  });

  // The page lists the newest scan first. Its progress bar is not read: it lags the scans.
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: events[0]!.description,
    last_update: null,
    expected_delivery: null,
    events: events.slice(0, 100),
    ...(events.length > 100 ? { history_truncated: true } : {}),
  };
}

/** Opens a tenant's status page, with one more try after a request that fails to connect or hangs. */
export class IplusTracker {
  constructor(
    private readonly tenant: IplusTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {},
  ) {}

  normalize(raw: string): string {
    return this.tenant.guide ? this.tenant.guide(raw) : iplusNumber(this.tenant, raw);
  }

  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const { provider } = this.tenant;
    const { response, bytes } = await fetchBounded(iplusUrl(this.tenant, number), {
      signal, headers: { Accept: 'text/html', 'User-Agent': userAgentOf(this.options.userAgent) },
    }, { provider, fetcher: this.options.fetcher, maxBytes: IPLUS_MAX_BYTES, timeoutMs, redirect: 'manual',
      allowHttpStatuses: [...REDIRECTS, 400, 401, 404, 405, 410, 429] });
    if (response.status === 429) throw new RateLimitedError(provider);
    // The page answers every number, an unknown one with its notice; a redirect, a sign-in or a missing page is a moved tracker.
    if (response.status !== 200) throw new TransportError(provider, `${provider} status page is unavailable`, { status: response.status });
    return parseIplus(this.tenant, decodeText(bytes, 'utf-8'), number);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = this.normalize(raw);
    // The first try gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: this.tenant.id, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

/** A courier's adapter on its iPlus tenant: `direct`, then `retry`. */
export const iplusAdapter = (tenant: IplusTenant): AdapterFactory => (environment) => {
  const tracker = new IplusTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: tenant.id, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => tracker.normalize(number))),
  };
};
