/**
 * The tracking form ControlBox gives each firm on its platform: `<base>rastreo.asp`, a classic ASP page that
 * renders one guide's card and status rows on the server. A firm brings the form's address, its name and its
 * status map (`controlboxStatusMap()` in `rastreoStatus.ts`); `controlboxRastreoAdapter()` does the rest.
 *
 * This reads the form's current template, a card and a list of rows. Older tenants still serve a table template
 * whose found page has not been seen; they are not read.
 */
import { DateTime } from 'luxon';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { classifyWording, languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { textFromHtml } from '../../core/transport/text.js';
import { CONTROLBOX_CHALLENGE, normalizeControlboxNumber } from './controlbox.js';

export { controlboxStatusMap, type ControlboxStatusEntry } from './rastreoStatus.js';

/** A firm's tracking form on ControlBox. */
export interface ControlboxRastreoTenant {
  /** The catalog id. */
  readonly carrier: string;
  /** The name errors and telemetry give. */
  readonly provider: string;
  /** The form the firm links, ending in `/app/rastreo/`. */
  readonly base: string;
  readonly statusMap: CarrierStatusMap;
}

// The form's script holds a dictionary of a few hundred kilobytes on some hosts; rows add a kilobyte each.
const MAX_BYTES = 1024 * 1024;
const DEFAULT_BUDGET_MS = 20_000;
const REDIRECTS = [301, 302, 303, 307, 308];
const GONE = [404, 410];
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
// What a browser shows of the page: comments, scripts and styles go, one left open to the end of the page. The
// scripts hold the row markup as templates and the dictionary holds the not-found wording; an ASP error runs inside a
// comment left open.
const HIDDEN = /<!--[\s\S]*?(?:-->|$)|<script\b[\s\S]*?(?:<\/script\s*>|$)|<style\b[\s\S]*?(?:<\/style\s*>|$)/gi;
// The page's answer for a number the firm does not know, as the form writes it with or without accents.
const NOT_FOUND = /gu[ií]a\s+no\s+encontrada|no\s+hay\s+gu[ií]as\s+relacionadas\s+a\s+este\s+n[uú]mero\s+de\s+tracking/i;
// The number the not-found box repeats.
const ASKED = /<div\b[^>]*\bclass\s*=\s*["']?error-title\b[^>]*>([\s\S]*?)<\/div>/i;
// The guide's number on its card, under "Guía / WHR".
const GUIDE = /<p\b[^>]*\bclass\s*=\s*["']?color-blue-grey\b[^>]*>([\s\S]*?)<\/p>/gi;
// The count of rows the page renders, beside "Status".
const COUNT = /<span\b[^>]*\bid\s*=\s*["']?spnCantStatus\b[^>]*>([\s\S]*?)<\/span>/i;
// The guide's weight on its card: "Peso: 19 Lb".
const WEIGHT = /<p>\s*Peso:\s*(\d{1,5}(?:\.\d{1,3})?)\s*(lb|kg)s?\s*<\/p>/i;
const KILOGRAMS: Readonly<Record<string, number>> = { lb: 0.45359237, kg: 1 };
const ITEM = /<div\b[^>]*\bclass\s*=\s*["'][^"']*\bwidget-activity-item\b[^"']*["'][^>]*>/gi;
// A row: its clock in bold, then its wording; its comment, a paragraph after them, is not read.
const ROW = /<span\b[^>]*\bclass\s*=\s*["']?semibold\b[^>]*>([^<]*)<\/span>\s*<span\b[^>]*>([^<]*)<\/span>/i;
// "6/12/2024 12:58:48 PM": month first, as the servers write a date; midnight shows as the date alone.
const CLOCK = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: (\d{1,2}):(\d{2}):(\d{2}) ([AP]M))?$/i;
// A UTF-8 sequence in the page's bytes read one by one, or a byte Windows-1252 reads apart from Latin-1.
const SEQUENCE = /[\xC2-\xDF][\x80-\xBF]|[\xE0-\xEF][\x80-\xBF]{2}|[\xF0-\xF4][\x80-\xBF]{3}|[\x80-\x9F]/g;
const UTF8 = new TextDecoder('utf-8', { fatal: true });
const WINDOWS_1252 = new TextDecoder('windows-1252');

/** The address the form posts to. */
export function controlboxRastreoUrl(tenant: ControlboxRastreoTenant): string {
  const base = new URL(tenant.base);
  if (base.protocol !== 'https:' || !/\/app\/rastreo\/$/i.test(base.pathname) || base.search || base.hash) {
    throw new TypeError(`Invalid ControlBox tracking form ${tenant.base}`);
  }
  return new URL('rastreo.asp', base).toString();
}

/**
 * The page's text. Hosts serve the template in UTF-8 or in Latin-1, whatever the header says, and a UTF-8 page
 * keeps Latin-1 bytes in its comments: each UTF-8 sequence is read as UTF-8 and every other byte as Windows-1252.
 */
export function controlboxPageText(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return binary.replace(SEQUENCE, (run) => {
    const raw = Uint8Array.from(run, (char) => char.charCodeAt(0));
    try {
      return UTF8.decode(raw);
    } catch {
      return WINDOWS_1252.decode(raw);
    }
  });
}

/** A row's wall clock, to the second or the day. The page names no zone, so it stays local. */
function wallClock(value: string, provider: string): string {
  const [, month, day, year, hour12, minute, second, half] = CLOCK.exec(value) ?? [];
  const hour = hour12 === undefined ? 0 : Number(hour12);
  const parsed = year ? DateTime.fromObject({
    year: Number(year), month: Number(month), day: Number(day),
    hour: hour12 === undefined ? 0 : (hour % 12) + (half!.toUpperCase() === 'PM' ? 12 : 0),
    minute: Number(minute ?? 0), second: Number(second ?? 0),
  }, { zone: 'UTC' }) : null;
  if (!parsed?.isValid || parsed.year < 2000 || (hour12 !== undefined && (hour < 1 || hour > 12))) {
    throw new SchemaError(provider, `${provider} returned an invalid scan time`);
  }
  return parsed.toFormat(hour12 === undefined ? 'yyyy-MM-dd' : "yyyy-MM-dd'T'HH:mm:ss");
}

/** A row's stage from the firm's map, else from the shared wording rules; wording neither knows stays without one. */
function rowStage(tenant: ControlboxRastreoTenant, wording: string): ClassifiedWording | null {
  const mapped = tenant.statusMap.stage(null, wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/**
 * The form's page for one number. A number the firm does not know gets a box saying "Guía no encontrada" and "no
 * hay guías relacionadas a este número de tracking" under the number asked. A guide gets a card with its number,
 * receipt date, weight and pieces, then a count and the rows newest first, each a clock, a wording and a comment.
 * The guide counts only when its number is the whole number asked, and its rows only when they are as many as the
 * count. The rows' clocks and wording and the card's weight are read: a comment is free text the firm's staff write. A page with
 * neither box nor card is a browser check, a failure on the server when its status says so, or a changed page.
 */
export function parseControlboxRastreo(page: string, raw: string, tenant: ControlboxRastreoTenant, status = 200): CarrierResult {
  const { provider } = tenant;
  const number = normalizeControlboxNumber(raw, provider);
  const visible = page.replace(HIDDEN, ' ');
  const guides = [...visible.matchAll(GUIDE)].map((match) => textFromHtml(match[1], 100));
  if (NOT_FOUND.test(visible)) {
    if (guides.length) throw new SchemaError(provider, `${provider} returned a guide and a missing guide together`);
    const asked = ASKED.exec(visible);
    if (asked && normalizeTrackingNumber(textFromHtml(asked[1], 100)) !== number) {
      throw new IndeterminateError(provider, `${provider} answered for another number`);
    }
    throw new NotFoundError(provider);
  }
  if (!guides.length) {
    if (CONTROLBOX_CHALLENGE.test(page.slice(0, 64_000))) throw new ChallengeError(provider, `${provider} answered with a browser check`);
    if (status !== 200) throw new TransportError(provider, `${provider} tracking form failed`, { status });
    throw new SchemaError(provider, `${provider} returned an unknown tracking page`);
  }
  if (guides.length > 1) throw new SchemaError(provider, `${provider} returned several guides`);
  if (normalizeTrackingNumber(guides[0]!) !== number) throw new IndeterminateError(provider, `${provider} answered for another shipment`);

  const count = textFromHtml(COUNT.exec(visible)?.[1], 20);
  if (!/^\d{1,4}$/.test(count)) throw new SchemaError(provider, `${provider} returned a guide without its status count`);
  const items = visible.split(ITEM).slice(1);
  if (items.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an oversized history`);
  if (items.length !== Number(count)) throw new SchemaError(provider, `${provider} returned a status count that does not match its rows`);
  const rows = items.map((item, index) => {
    const [, clock, text] = ROW.exec(item) ?? [];
    const description = textFromHtml(text, 200);
    if (clock === undefined || !description) throw new SchemaError(provider, `${provider} returned a status without its clock or wording`);
    const local = wallClock(textFromHtml(clock, 40), provider);
    const staged = rowStage(tenant, description);
    const event: CarrierEvent = {
      local_time: local,
      description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    return { event, index, day: local.slice(0, 10) };
  });
  if (!rows.length) throw new NoHistoryError(provider);
  // Newest day first; rows of one day keep the page's order, as a row written without a time has none to sort by.
  rows.sort((a, b) => (a.day === b.day ? a.index - b.index : a.day < b.day ? 1 : -1));
  const events = rows.map(({ event }) => event);

  const newest = events[0]!;
  const lead = leadingScan(events, tenant.statusMap);
  const stage = lead?.stage as Stage | undefined;
  const [, weight, unit] = WEIGHT.exec(visible) ?? [];
  const kilograms = weight ? Number((Number(weight) * KILOGRAMS[unit!.toLowerCase()]!).toFixed(3)) : 0;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time!,
    expected_delivery: null,
    ...(kilograms > 0 ? { weight_kg: kilograms } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

/** One lookup: the form's request, then its page read for the number. */
export async function controlboxRastreoLookup(tenant: ControlboxRastreoTenant, number: string, options: { signal: AbortSignal;
  timeoutMs: number; fetcher?: typeof fetch; userAgent?: string }): Promise<CarrierResult> {
  const { provider } = tenant;
  const body = new URLSearchParams({ nrogui: number, Submit: 'Buscar', ffw: '00001' }).toString();
  const headers = { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'Content-Type': 'application/x-www-form-urlencoded',
    Referer: tenant.base, 'User-Agent': userAgentOf(options.userAgent) };
  // Some hosts answer HTTP 500 with the whole page above an ASP error, found or not; a 403 is read for a browser check.
  const { response, bytes } = await fetchBounded(controlboxRastreoUrl(tenant), { method: 'POST', body, headers, signal: options.signal }, {
    provider, fetcher: options.fetcher, maxBytes: MAX_BYTES, timeoutMs: Math.max(1, Math.floor(options.timeoutMs)),
    redirect: 'manual', allowHttpStatuses: [...REDIRECTS, ...GONE, 403, 500],
  });
  // A firm whose subscription lapsed is sent to the form's start page.
  if (REDIRECTS.includes(response.status)) throw new TransportError(provider, `${provider} redirected its tracking form`, { status: response.status });
  if (GONE.includes(response.status)) throw new TransportError(provider, `${provider} tracking form is unavailable`, { status: response.status });
  return parseControlboxRastreo(controlboxPageText(bytes), number, tenant, response.status);
}

/** A firm's tracker: one lookup, and one more when the first fails to reach the form or hangs. */
export class ControlboxRastreoTracker {
  constructor(private readonly tenant: ControlboxRastreoTenant,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeControlboxNumber(raw, this.tenant.provider);
    const read = (signal: AbortSignal, timeoutMs: number) => controlboxRastreoLookup(this.tenant, number,
      { signal, timeoutMs, fetcher: this.options.fetcher, userAgent: this.options.userAgent });
    // The first gets half of the budget, so the retry fits in the rest.
    return runSteps({ carrier: this.tenant.carrier, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => read(signal, remainingMs)),
    ]);
  }
}

/** A firm's adapter. */
export function controlboxRastreoAdapter(tenant: ControlboxRastreoTenant): AdapterFactory {
  return (environment) => {
    const tracker = new ControlboxRastreoTracker(tenant, { fetcher: environment.fetcher, recorder: environment.recorder,
      userAgent: environment.userAgent });
    return {
      id: tenant.carrier, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input.number, context),
      recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
        () => accepted(() => normalizeControlboxNumber(number, tenant.provider))),
    };
  };
}
