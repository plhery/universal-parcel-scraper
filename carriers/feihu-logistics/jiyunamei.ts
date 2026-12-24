/**
 * The jiyunamei.com forwarder platform's guest tracker. A tenant's page, `<tenant>.jiyunamei.com:<port>/track/ViewTrack`,
 * served over plain HTTP only, names the tenant in its script (`var Company = '<tenant>'`) and posts the numbers,
 * comma separated, with the tenant's code as a guest to `/ashx/a3.ashx` (`module=Track&method=query&guest=1`).
 * The reply lists one summary row per number in `TabList[0].Data`: its customer (`NO1`), waybill (`NO2`), transfer
 * (`NO3`) and second-leg (`NO4`) numbers, the express that took it over (`Transit`), its destination, its latest
 * status and the row's id (`CheckinID`). A number the tenant does not hold comes back as itself with an empty id,
 * which the page shows as "无此单号". A held number's history is `Tab<CheckinID>[0].Data`: rows of a time (`a`), a
 * place (`b`) and words (`c`), or, when that table's `rsCount` is 1000, a time and words (`time`, `context`).
 * A tenant the platform does not know answers `{"Error":"Company设置错误"}`.
 */
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { countryCode } from '../../core/time/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export interface JiyunameiTenant {
  readonly carrier: string;
  readonly provider: string;
  /** The tenant's code on the platform, its page's `Company`, which is also its host's first label. */
  readonly company: string;
  /** The port the firm's own site links to; every port of the platform serves every tenant. */
  readonly port: number;
}

export interface JiyunameiOptions { fetcher?: typeof fetch; userAgent?: string }

// A few numbers' reply is a few kilobytes.
const MAX_BYTES = 256 * 1024;
const MAX_SUMMARIES = 20;
const MAX_ROWS = 300;
// A customer, waybill or transfer number: 4 to 40 letters, digits, hyphens and underscores, with a digit.
const NUMBER = /^(?=[A-Z_-]*\d)[A-Z0-9_-]{4,40}$/;
// "2026-02-07 11:25:33", "2026/2/7 11:25" or "2026-02-07T11:25:33.123", an offset kept when given.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,7})?)?(Z|[+-]\d{2}:\d{2})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// The express a tenant names as taking the parcel over, as the page links it: by a part of its name.
const EXPRESSES: readonly (readonly [string, string])[] = [['TNT', 'tnt'], ['DHL', 'dhl-express'], ['FEDEX', 'fedex'], ['UPS', 'ups']];

/** No wording of the platform's own: rows are staged by the shared wording rules, and a row they do not read has no stage. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');

/** The tenant's host and the tracking page on it. */
export const jiyunameiOrigin = (tenant: JiyunameiTenant) => `http://${tenant.company}.jiyunamei.com:${tenant.port}`;
export const jiyunameiPage = (tenant: JiyunameiTenant) => `${jiyunameiOrigin(tenant)}/track/ViewTrack`;

/** A number on a jiyunamei tracker, upper case and without spaces. */
export function normalizeJiyunameiNumber(raw: string, provider: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(provider, `${provider} numbers are 4 to 40 letters, digits, hyphens and underscores`);
  return number;
}

/** A row's time: an instant when the reply gives its offset, else the wall clock of the place that wrote it. */
function rowTime(value: unknown, provider: string): { time: string } | { local_time: string } {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(provider, `${provider} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
    || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute) {
    throw new SchemaError(provider, `${provider} returned an invalid row time`);
  }
  const pad = (part: number) => String(part).padStart(2, '0');
  const wall = `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
  if (!match[7]) return { local_time: wall };
  return { time: new Date(`${wall}${match[7]}`).toISOString().replace('.000Z', 'Z') };
}

/** The express that took the parcel over and its number, when the tenant names one the catalog tracks and the number is its own. */
function handoff(summary: Record<string, unknown>): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const label = text(summary.Transit, 64).toUpperCase();
  const partner = EXPRESSES.find(([name]) => label.includes(name))?.[1];
  const number = squeeze(text(summary.NO3, 64));
  if (!partner || !/^[A-Z0-9]{4,40}$/.test(number)) return {};
  return (detectCarrierMatch(number).candidates as string[]).includes(partner)
    ? { delivery_carrier: partner, delivery_tracking_number: number } : {};
}

/**
 * The reply for one number. The summary row that names it by one of its four numbers is read; its history
 * gives a time, a place and words, or a time and words. Without a history, its latest status and that
 * status's time make one row. Rows are staged by the shared wording rules. The waybill number is canonical
 * when another of the parcel's numbers was asked. The courier, the signer and the pickup point are the ones a
 * row's sentence names. The destination is the row's country (`CountryEn`) beside the city the page shows under 目的地;
 * China, where the forwarders send from, is never taken for it.
 */
export function parseJiyunameiReply(body: string, raw: string, tenant: JiyunameiTenant): CarrierResult {
  const { provider } = tenant;
  const number = normalizeJiyunameiNumber(raw, provider);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new SchemaError(provider, `${provider} returned a reply that is not JSON`);
  }
  if (!isRecord(payload)) throw new SchemaError(provider, `${provider} returned an invalid reply`);
  // The platform no longer knows the tenant: a moved service, not a missing parcel.
  if (typeof payload.Error === 'string') throw new TransportError(provider, `${provider} tracker refused the tenant`, { status: 200 });
  if (payload.success !== true) throw new IndeterminateError(provider, `${provider} refused the lookup`);
  const table: unknown = Array.isArray(payload.TabList) ? payload.TabList[0] : undefined;
  if (!isRecord(table) || !Array.isArray(table.Data) || table.Data.length > MAX_SUMMARIES) {
    throw new SchemaError(provider, `${provider} returned an invalid reply`);
  }
  const summaries = table.Data.map((row) => {
    if (!isRecord(row)) throw new SchemaError(provider, `${provider} returned an invalid summary`);
    return { row, numbers: [row.NO1, row.NO2, row.NO3, row.NO4].map((value) => squeeze(text(value, 64))) };
  });
  const held = summaries.find(({ numbers }) => numbers.includes(number));
  if (!held) throw new IndeterminateError(provider, `${provider} answered for another number`);
  const id = text(held.row.CheckinID, 20);
  // The page reads an empty or zero id as "无此单号".
  if (!id || id === '0') throw new NotFoundError(provider);
  if (!/^\d{1,18}$/.test(id)) throw new SchemaError(provider, `${provider} returned an invalid summary`);

  const detail = payload[`Tab${id}`];
  const history = Array.isArray(detail) && isRecord(detail[0]) ? detail[0] : undefined;
  if (detail !== undefined && detail !== '' && (!history || !Array.isArray(history.Data) || history.Data.length > MAX_ROWS)) {
    throw new SchemaError(provider, `${provider} returned an invalid history`);
  }
  const plain = history?.rsCount === 1000;
  const rows: Record<string, unknown>[] = (history?.Data as unknown[] | undefined)?.map((row) => {
    if (!isRecord(row)) throw new SchemaError(provider, `${provider} returned an invalid row`);
    return plain ? { when: row.time, words: row.context } : { when: row.a, place: row.b, words: row.c };
  }) ?? [];
  if (!rows.length && text(held.row.trackLast, 300) && text(held.row.trackLastTime, 40)) {
    rows.push({ when: held.row.trackLastTime, words: held.row.trackLast });
  }

  const seen = new Set<string>();
  const timed: { at: string; event: CarrierEvent }[] = [];
  for (const row of rows) {
    const description = text(row.words, 300);
    if (!description || !text(row.when, 40)) continue;
    const when = rowTime(row.when, provider);
    const location = text(row.place, 120);
    const at = 'time' in when ? when.time : when.local_time;
    const key = JSON.stringify([at, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    timed.push({ at, event: { ...when, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) } });
  }
  if (!timed.length) throw new NoHistoryError(provider);

  const events = timed.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const waybill = held.numbers[1]!;
  const country = countryCode(text(held.row.CountryEn, 80)), destination = country === 'CN' ? null : country;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    ...(waybill && waybill !== number && NUMBER.test(waybill) ? { canonical_tracking_number: waybill } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...handoff(held.row),
    ...relayedFields(events, stage),
    events,
  };
}

/** One guest lookup on the tenant's tracker, as its page posts it. */
export async function readJiyunamei(number: string, tenant: JiyunameiTenant, options: JiyunameiOptions,
  signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
  const { provider, company } = tenant;
  const origin = jiyunameiOrigin(tenant);
  const { response, bytes } = await fetchBounded(`${origin}/ashx/a3.ashx`, {
    method: 'POST', signal,
    body: new URLSearchParams({ module: 'Track', method: 'query', guest: '1', Company: company, NOS: number, dataType: 'json' }).toString(),
    headers: { Accept: 'application/json, text/javascript, */*; q=0.01',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest',
      Referer: jiyunameiPage(tenant), Origin: origin, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs, redirect: 'manual',
    allowHttpStatuses: [301, 302, 303, 307, 308, 400, 404, 405, 410] });
  // The route answers every number; anything but HTTP 200 is a moved route or a request the server now refuses.
  if (response.status !== 200) throw new TransportError(provider, `${provider} tracking lookup is unavailable`, { status: response.status });
  return parseJiyunameiReply(decodeText(bytes, 'utf-8'), number, tenant);
}

class Tracker {
  constructor(private readonly tenant: JiyunameiTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  private read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    return readJiyunamei(number, this.tenant, { fetcher: this.options.fetcher, userAgent: this.options.userAgent }, signal, timeoutMs);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeJiyunameiNumber(raw, this.tenant.provider);
    // A lookup that fails to reach the server, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

/** A tenant's adapter: its tracker's guest lookup, and recognition from it. */
export function jiyunameiAdapter(tenant: JiyunameiTenant): AdapterFactory {
  return (environment) => {
    const tracker = new Tracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => normalizeJiyunameiNumber(number, tenant.provider))),
    };
  };
}
