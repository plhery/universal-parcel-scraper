import { load, type CheerioAPI } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type ClassifiedWording } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';

// The ECCANG order system (易仓订单系统) Chinese forwarders run on their own hosts. Its guest tracker,
// `/default/index/track`, lists the shipments it finds for the numbers in `trackNos`. Asked by GET it needs no
// image code, session or account; the form on `get-track-detail` asks for an image code only for its own POST.

/** A shipment's page is a few kilobytes. */
export const ECCANG_MAX_BYTES = 256 * 1024;
// Bot checks a cloud firewall could put in place of the page.
const CHALLENGE = /acw_sc__v2|_waf_|aliyun_waf|_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|滑动验证|slide to verify|captcha/i;
// What the tracker is asked: letters and digits, at least one a digit. A space or comma would ask for two numbers.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?::(\d{2}))?$/;
const MAX_ROWS = 500;

/** A forwarder's order system: where it is, and how its scans read. */
export interface EccangTenant {
  readonly carrier: string;
  readonly provider: string;
  /** The order system's origin, as `http://<host>[:port]`. */
  readonly origin: string;
  /** A scan's stage by its wording, or null. */
  readonly stage: (wording: string) => ClassifiedWording | null;
}

/** A tenant whose own wordings have not been seen: a row takes the shared wording rules, and one they do not read has no stage. */
export function eccangPlainTenant(carrier: string, provider: string, origin: string): EccangTenant {
  return {
    carrier, provider, origin,
    stage: (wording) => {
      const worded = classifyWording(wording, 'in_transit');
      return worded.source === 'none' ? null : worded;
    },
  };
}

/** The number as the tracker is asked for it: the whole number, in capitals, without spaces. */
export function eccangNumber(raw: string, provider: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} looks parcels up by 6 to 40 letters and digits`);
  return number;
}

export const eccangLookupUrl = (tenant: EccangTenant, number: string): string =>
  `${tenant.origin}/default/index/track?trackNos=${encodeURIComponent(number)}`;

const text = ($: CheerioAPI, node: Parameters<CheerioAPI>[0]) => $(node).text().replace(/\s+/g, ' ').trim();

/** A row's wall clock, to the second or to the minute, with no offset: each scan keeps the clock of its place. */
function wallClock(value: string, provider: string): string {
  const match = CLOCK.exec(value);
  const local = match ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : '';
  // Parsing in UTC checks the calendar digits only; a clock that does not read back unchanged is not kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(provider, `${provider} returned a scan without a readable clock`);
  }
  return local;
}

/**
 * The tracker's page for one number. It lists each shipment it finds by its tracking number, the forwarder's
 * waybill or the customer's reference, with a hidden table of its scans in English and in Chinese, which hold the
 * same rows. The shipment read is the one whose row names the whole number; an unknown number leaves one empty row.
 */
export function parseEccangTrack(tenant: EccangTenant, html: string, raw: string): CarrierResult {
  const { provider } = tenant;
  const number = eccangNumber(raw, provider);
  const $ = load(html);
  const list = $('#table-module-list-data');
  if (!list.length || !$('form[action="/default/index/track"]').length) {
    if (CHALLENGE.test(html)) throw new ChallengeError(provider, `${provider} asked for a browser check`);
    throw new IndeterminateError(provider, `${provider} answered with a page that is not its tracker`);
  }
  const rows = list.children('tr.table-module-b1').toArray();
  if (rows.length === 1 && $(rows[0]).children('td').length === 1 && !text($, rows[0])) throw new NotFoundError(provider);
  const row = rows.find((candidate) => $(candidate).children('td').slice(0, 3).toArray()
    .some((cell) => text($, cell).toUpperCase() === number));
  if (!row) throw new IndeterminateError(provider, `${provider} listed no shipment under the requested number`);
  const cells = $(row).children('td').toArray().map((cell) => text($, cell));
  const [tracking = '', , , country = '', latestClock = '', latestPlace = '', latestText = ''] = cells;
  const id = /#track_(\d+)/.exec($(row).find('a[onclick]').attr('onclick') ?? '')?.[1];
  const detail = id ? $(`#en_${id}`).length ? $(`#en_${id}`) : $(`#cn_${id}`) : $();
  const events: CarrierEvent[] = [];
  const stages: (ClassifiedWording | null)[] = [];
  const seen = new Set<string>();
  const add = (clock: string, location: string, description: string) => {
    if (!description || events.length >= MAX_ROWS) return;
    const local = wallClock(clock, provider);
    const key = JSON.stringify([local, location, description]);
    if (seen.has(key)) return;
    seen.add(key);
    const stage = tenant.stage(description);
    stages.push(stage);
    events.push({ local_time: local, description, ...(location ? { location } : {}),
      ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) });
  };
  for (const scan of detail.find('tr').not('.table-module-title').toArray()) {
    const [clock = '', location = '', description = ''] = $(scan).children('td').toArray().map((cell) => text($, cell));
    add(clock, location, description);
  }
  // A shipment whose scans the page leaves out still shows its latest.
  if (!events.length && latestClock) add(latestClock, latestPlace, latestText);
  if (!events.length) throw new NoHistoryError(provider);
  const latest = events[0]!;
  const stage = stages[0];
  // Asked by the waybill or the reference, the tracking number is the one the parcel travels under onward.
  const onward = tracking.toUpperCase();
  return {
    status: stage ? languageStageStatus(stage.stage) : 'unknown',
    ...(stage ? { current_stage: stage.stage, current_stage_source: stage.source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time ?? null,
    expected_delivery: null,
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...(NUMBER.test(onward) && onward !== number ? { delivery_tracking_number: onward } : {}),
    events,
  };
}

export interface EccangOptions { readonly fetcher?: typeof fetch; readonly recorder?: StepRecorder; readonly userAgent?: string }

export class EccangTracker {
  constructor(private readonly tenant: EccangTenant, private readonly options: EccangOptions = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const { tenant } = this;
    const number = eccangNumber(raw, tenant.provider);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const { response, bytes } = await fetchBounded(eccangLookupUrl(tenant, number), { method: 'GET', signal, headers: {
        Accept: 'text/html,application/xhtml+xml', 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: tenant.provider, fetcher: this.options.fetcher, maxBytes: ECCANG_MAX_BYTES,
        timeoutMs: Math.max(1, Math.floor(timeoutMs)), redirect: 'manual', allowHttpStatuses: [301, 302, 303, 307, 308, 404, 410] });
      // An unknown number is HTTP 200 too; anything else is a moved route.
      if (response.status !== 200) throw new TransportError(tenant.provider, `${tenant.provider} tracking page is unavailable`, { status: response.status });
      return parseEccangTrack(tenant, decodeText(bytes), number);
    };
    // A request that fails to reach the tracker, or hangs, gets one more try: the
    // first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

export function eccangAdapter(tenant: EccangTenant): AdapterFactory {
  return (environment) => {
    const tracker = new EccangTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => eccangNumber(number, tenant.provider))),
    };
  };
}
