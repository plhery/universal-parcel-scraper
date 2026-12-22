/**
 * KuljetusVelho's track and trace, LogiSystems' shared tracker for Finnish transport companies. Each company
 * is a tenant chosen by `env` in the page's address: `app.kuljetusvelho.fi/webtrack.php?env=<tenant>`.
 *
 * The page's script asks the same address with `ajax=1`, an action (`TrackWaybill` for a waybill number),
 * the search type, the number as `query` and the language, and reads the Windows-1252 HTML it answers.
 * A shipment comes as two `table.trackinfo` tables: the first lists the shipment's identifiers in rows of a
 * label and a value, the waybill number first, then the order number and the sender's and receiver's
 * references; the second has two heading rows, then a row per event, oldest first, with its date
 * (`12.10.2026`), time (`07:42`), place and wording. Anything else is a message the page shows as it is;
 * an unknown number gets "We couldn't find what you were looking for." (Finnish: "Hakemaasi lähetystä ei
 * löytynyt.").
 *
 * The page shows an event's date and time unchanged, so they are a wall clock.
 */
import { load } from '../../core/transport/html.js';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { clean } from '../../core/transport/text.js';

export const KULJETUSVELHO_PAGE = 'https://app.kuljetusvelho.fi/webtrack.php';
// A shipment's reply is a few kilobytes; the bare page is about a megabyte of inlined fonts.
export const KULJETUSVELHO_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
const NOT_FOUND = /^(?:We couldn't find what you were looking for|Hakemaasi lähetystä ei löytynyt)\.?$/i;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Access Denied|Attention Required)|g-recaptcha|h-captcha/i;
// "12.10.2026" and "07:42", the time also with a dot or seconds.
const DATE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;
const TIME = /^(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?$/;

/** One KuljetusVelho tenant: its `env`, the provider name its errors carry, and how its scans are staged. */
export interface KuljetusvelhoTenant {
  readonly env: string;
  readonly provider: string;
  readonly statusMap: CarrierStatusMap;
  readonly stage: (wording: string) => ClassifiedWording | null;
}

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** The address the tracking page asks for a waybill number, in English. */
export function kuljetusvelhoLookupUrl(env: string, number: string): string {
  const url = new URL(KULJETUSVELHO_PAGE);
  for (const [key, value] of [['env', env], ['lang', 'en'], ['ajax', '1'], ['action', 'TrackWaybill'], ['searchType', 'waybill'], ['query', number]]) {
    url.searchParams.set(key!, value!);
  }
  return url.href;
}

/** An event's wall clock, checked as a real date and time. */
function wallClock(provider: string, date: string, time: string): string {
  const day = DATE.exec(date), clock = TIME.exec(time);
  if (!day || !clock) throw new SchemaError(provider, `${provider} returned an invalid event time`);
  const [dd, mm, yyyy] = day.slice(1, 4).map(Number) as [number, number, number];
  const [hh, mi, ss] = [Number(clock[1]), Number(clock[2]), Number(clock[3] ?? 0)];
  const check = new Date(Date.UTC(yyyy, mm - 1, dd, hh, mi, ss));
  if (check.getUTCFullYear() !== yyyy || check.getUTCMonth() !== mm - 1 || check.getUTCDate() !== dd || check.getUTCHours() !== hh
    || check.getUTCMinutes() !== mi || check.getUTCSeconds() !== ss) throw new SchemaError(provider, `${provider} returned an invalid event time`);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${yyyy}-${pad(mm)}-${pad(dd)}T${pad(hh)}:${pad(mi)}:${pad(ss)}`;
}

/**
 * The reply for one waybill number: its events newest first, at their wall clocks, staged by the tenant.
 * The identifiers' table names the waybill number first; it must be the number asked for. The order number,
 * the references and the delivering company's name are not kept.
 */
export function parseKuljetusvelhoReply(tenant: KuljetusvelhoTenant, html: string, number: string): CarrierResult {
  const { provider } = tenant;
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
  const $ = load(html);
  $('script,style,noscript,template').remove();
  const tables = $('table.trackinfo');
  if (tables.length < 2) {
    if (/<title>/i.test(html)) throw new SchemaError(provider, `${provider} answered with its page instead of a shipment`);
    const message = clean($.root().text(), 300);
    if (NOT_FOUND.test(message)) throw new NotFoundError(provider);
    if (!message) throw new SchemaError(provider, `${provider} returned an empty reply`);
    throw new IndeterminateError(provider, `${provider} answered with a message instead of a shipment`);
  }
  if (tables.length > 2) throw new IndeterminateError(provider, `${provider} returned several shipments`);

  const identifiers = tables.eq(0).find('tr').toArray().map((row) => $(row).children('td,th'))
    .filter((cells) => cells.length === 2);
  const waybill = identifiers.length ? squeeze(clean(identifiers[0]!.eq(1).text(), 100)) : '';
  if (waybill !== number) throw new IndeterminateError(provider, `${provider} answered for another shipment`);

  const rows = tables.eq(1).find('tr').toArray().slice(2);
  if (rows.length > MAX_EVENTS) throw new SchemaError(provider, `${provider} returned an oversized history`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    const cells = $(row).children('td,th');
    if (cells.length < 4) continue;
    const cell = (index: number, max: number) => clean(cells.eq(index).text(), max);
    const description = cell(3, 300);
    if (!description) continue;
    const local_time = wallClock(provider, cell(0, 20), cell(1, 20));
    const location = cell(2, 160);
    const key = JSON.stringify([local_time, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = tenant.stage(description);
    events.push({ local_time, description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(provider, undefined, { reason: 'listed' });

  // Newest first, as the page shows them; events at the same minute keep the reverse of the reply's order.
  const ordered = events.reverse().sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = ordered[0]!;
  const lead = leadingScan(ordered, tenant.statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events: ordered,
  };
}

/** Asks the tenant's tracker for one waybill number, as its page does, and reads the reply. */
export async function readKuljetusvelho(tenant: KuljetusvelhoTenant, number: string, options: {
  signal: AbortSignal; timeoutMs: number; fetcher?: typeof fetch; userAgent?: string;
}): Promise<CarrierResult> {
  const { provider, env } = tenant;
  const page = new URL(KULJETUSVELHO_PAGE);
  page.searchParams.set('env', env);
  const { response, bytes } = await fetchBounded(kuljetusvelhoLookupUrl(env, number), {
    signal: options.signal,
    headers: { Accept: 'text/html, */*; q=0.01', Referer: page.href, 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider, fetcher: options.fetcher, maxBytes: KULJETUSVELHO_MAX_BYTES, timeoutMs: options.timeoutMs, redirect: 'manual',
    allowHttpStatuses: [301, 302, 303, 307, 308, 400, 401, 403, 404, 405, 410, 429] });
  if (response.status === 429) throw new RateLimitedError(provider);
  // The tracker answers every number, an unknown one with its message; a redirect, a refusal or a missing page is a moved service.
  if (response.status !== 200) throw new TransportError(provider, `${provider} tracker is unavailable`, { status: response.status });
  return parseKuljetusvelhoReply(tenant, decodeText(bytes, 'windows-1252'), number);
}
