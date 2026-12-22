/**
 * Highlight Express's tracker. Its tracking page at highlightexpress.co.uk/shipment-tracking runs the Order
 * Tracking WordPress plugin, whose script posts the number as `order_number`, with the action
 * `ewd_otp_get_order` and the nonce the page gives every visitor, to `wp-admin/admin-ajax.php`. The reply is
 * WordPress's JSON envelope: `success` false with the plugin's message in `data.output` ("There are no order
 * statuses for tracking number: " and the number for one it does not hold, another message when it refuses
 * access), or `success` true with the order's HTML in `data.output`, from the plugin's templates: its fields
 * (`.ewd-otp-tracking-results-field`, a label and a value: the number, the order's name, notes and custom
 * fields) and its statuses (`.ewd-otp-status-label`, each the status, its location and its time), oldest
 * first. A nonce it no longer takes gets HTTP 403 and `-1`.
 *
 * The plugin prints a status's time in the site's zone, in the layout the site sets (by default
 * `14-03-2026 10:32:05`), without an offset, so it is a wall clock.
 */
import { load, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Highlight Express';
// A reply is a few kilobytes of HTML in JSON.
export const HIGHLIGHT_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 200;
// Highlight publishes no layout; its form suggests HL. 4 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{3,39}$/;
// The plugin's message for a number it does not hold, with the number it was asked.
const NOT_FOUND = /^There are no order statuses for tracking number:\s*(.*)$/i;
// The nonce the plugin's script reads, printed into the page.
const NONCE = /\bewd_otp_php_data\s*=\s*\{[^}]*?"nonce"\s*:\s*"([0-9a-f]{6,32})"/;
// A field label that names the number.
const NUMBER_LABEL = /\bnumber\b|\bno\b/i;
// "14-03-2026 10:32:05", "14/03/2026 10:32" or "2026-03-14 10:32:05": a four-digit year, then a time or not.
const ISO_CLOCK = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const DAY_FIRST_CLOCK = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}),?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|sgcaptcha|wpmudev-captcha/i;

/** Highlight's statuses are names its staff keep, without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** The page's nonce, or null when it prints none. */
export function highlightNonce(page: string): string | null {
  return NONCE.exec(page)?.[1] ?? null;
}

/** Whether a reply refuses the nonce it was sent, which a fresh page replaces. */
export function refusesNonce(status: number, body: string): boolean {
  return status === 403 && body.trim() === '-1';
}

/** Whether a reply is a browser check rather than the tracker's answer. */
export function challenged(body: string): boolean {
  return CHALLENGE.test(body.slice(0, 64_000));
}

/** A Highlight number, upper case and without spaces. */
export function normalizeHighlightNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

/** A status's wall clock in an ISO or day-first layout, checked as a real date and time; null for any other. */
function wallClock(written: string): string | null {
  const iso = ISO_CLOCK.exec(written);
  const dayFirst = iso ? null : DAY_FIRST_CLOCK.exec(written);
  const parts = iso ? [iso[1], iso[2], iso[3], iso[4], iso[5], iso[6]] : dayFirst ? [dayFirst[3], dayFirst[2], dayFirst[1], dayFirst[4], dayFirst[5], dayFirst[6]] : null;
  if (!parts) return null;
  const [year, month, day] = parts.slice(0, 3).map(Number) as [number, number, number];
  const timed = parts[3] !== undefined;
  const [hour, minute, second] = timed ? parts.slice(3).map((part) => Number(part ?? 0)) as [number, number, number] : [0, 0, 0];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) return null;
  const pad = (part: number) => String(part).padStart(2, '0');
  const date = `${year}-${pad(month)}-${pad(day)}`;
  return timed ? `${date}T${pad(hour)}:${pad(minute)}:${pad(second)}` : date;
}

const textOf = ($: CheerioAPI, node: AnyNode | undefined, max: number) => (node ? clean($(node).text(), max) : '');

/** The numbers the order's own fields show under a label that names a number, upper case and without spaces. */
function shownNumbers($: CheerioAPI): string[] {
  return $('.ewd-otp-order-results').first().children('.ewd-otp-tracking-results-field').not('.ewd-otp-custom-field').toArray()
    .filter((field) => NUMBER_LABEL.test(clean($(field).children('.ewd-otp-tracking-results-label').text(), 120)))
    .map((field) => clean($(field).children('.ewd-otp-tracking-results-value').text(), 80).toUpperCase().replace(/\s+/gu, ''))
    .filter(Boolean);
}

/** The order's statuses, newest first, staged by their wording. */
function readStatuses($: CheerioAPI): CarrierEvent[] {
  const rows = $('.ewd-otp-order-results .ewd-otp-status-label').toArray()
    .map((row) => $(row).children('.ewd-otp-statuses').toArray())
    .filter((cells) => cells.length);
  if (rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of statuses`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const cells of rows) {
    if (cells.length < 2 || cells.length > 3) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status row`);
    const description = textOf($, cells[0], 300);
    if (!description) continue;
    const local_time = wallClock(textOf($, cells[cells.length - 1], 60));
    if (!local_time) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
    const location = cells.length === 3 ? textOf($, cells[1], 160) : '';
    const key = JSON.stringify([local_time, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  // Newest first: the plugin lists the statuses oldest first, and that order breaks ties.
  events.reverse();
  const sortKey = (event: CarrierEvent) => event.local_time!;
  return events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
}

/**
 * The tracker's reply for one number: the plugin's message for a number it does not hold is not found,
 * another message is inconclusive; an order's statuses come newest first. The order's name, notes, customer
 * and custom fields are not read.
 */
export function parseHighlightReply(body: string, raw: string): CarrierResult {
  const number = normalizeHighlightNumber(raw);
  if (challenged(body)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.success !== 'boolean' || !isRecord(reply.data) || typeof reply.data.output !== 'string') {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  const output = reply.data.output;
  if (!reply.success) {
    const missing = NOT_FOUND.exec(clean(output, 300));
    if (!missing) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
    if (missing[1]!.toUpperCase().replace(/\s+/gu, '') !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
    throw new NotFoundError(PROVIDER);
  }

  const $ = load(output.slice(0, HIGHLIGHT_MAX_BYTES));
  if (!$('.ewd-otp-order-results').length) throw new SchemaError(PROVIDER, `${PROVIDER} returned an order without its results`);
  const shown = shownNumbers($);
  if (shown.length && !shown.includes(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const events = readStatuses($);
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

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
