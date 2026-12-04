/**
 * AZ Traders' tracker is the Order Tracking plugin (Etoile Web Design) on its WordPress site. The plugin's
 * `ewd_otp_get_order` action answers `{success, data: {output}}`: on success, the order's HTML with its number and one
 * row per status (status, location, date), oldest first; else a sentence such as "There are no order statuses for
 * tracking number: <number>".
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { escapeRegExp, textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap } from './status.js';

export const CARRIER = 'az-traders';
export const PROVIDER = 'AZ Traders';
export const AZ_PAGE_MAX_BYTES = 1_000_000;
export const AZ_MAX_BYTES = 256 * 1024;
const MAX_ROWS = 200;
// The slips carry ten digits from 1800; the plugin's order numbers are free text, so letters and hyphens pass too.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,30}$/;
// The plugin's settings on the tracking page: `var ewd_otp_php_data = {"nonce":"…",…}`.
const SETTINGS = /var\s+ewd_otp_php_data\s*=\s*(\{[^<]*?\})\s*(?:;|\n|\/\*)/u;
const CHALLENGE = /Checking your browser|hc_js_gate|_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access denied)/i;
// "01-12-2025 11:04:56": the site's date format, day first, on the site's wall clock.
const CLOCK = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?$/;
// A status row opens with this; its cells run to the next row or the end of the list.
const ROW_START = "<div class='ewd-otp-status-label' role='listitem'>";
const CELL = /<div class='ewd-otp-statuses'>([\s\S]*?)<\/div>/gu;
const FIELD = /<div class='ewd-otp-tracking-results-label'>\s*([^<]*?)\s*<\/div>\s*<div class='ewd-otp-tracking-results-value'>([\s\S]*?)<\/div>/gu;

/** An order number as the slips print it: upper case, without spaces. */
export function normalizeAzNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 60 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} tracking numbers are 4 to 30 letters, digits and hyphens`);
  return number;
}

/** The nonce the tracking page gives the plugin's form; a guest's is the same for every visitor for half a day. */
export function parseAzNonce(html: string): string {
  const settings = SETTINGS.exec(html);
  let parsed: unknown;
  try {
    parsed = settings ? JSON.parse(settings[1]!) : undefined;
  } catch {
    parsed = undefined;
  }
  const nonce = isRecord(parsed) ? parsed.nonce : undefined;
  if (typeof nonce === 'string' && /^[0-9a-f]{10}$/.test(nonce)) return nonce;
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
  throw new SchemaError(CARRIER, `${PROVIDER} tracking page did not carry its tracking nonce`);
}

function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid status date`);
  const [, day, month, year, hour, minute, second = '00'] = match;
  const local = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  const check = new Date(`${local}Z`);
  if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 19) !== local) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid status date`);
  }
  return local;
}

/** The plugin's reply for the number asked. */
export function parseAzTraders(payload: unknown, raw: string): CarrierResult {
  const number = normalizeAzNumber(raw);
  if (!isRecord(payload) || typeof payload.success !== 'boolean' || !isRecord(payload.data) || typeof payload.data.output !== 'string') {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid envelope`);
  }
  const output = payload.data.output;
  if (!payload.success) {
    const said = textFromHtml(output, 300);
    if (new RegExp(`^There are no order statuses for tracking number: ${escapeRegExp(number)}$`, 'iu').test(said)) {
      throw new NotFoundError(CARRIER, `${PROVIDER} has no order under this number`);
    }
    throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  }
  const fields = new Map([...output.matchAll(FIELD)].map((match) => [textFromHtml(match[1], 80).replace(/:$/u, ''), textFromHtml(match[2], 200)]));
  if (!fields.has('Order Number')) throw new SchemaError(CARRIER, `${PROVIDER} returned an order without its number`);
  if (fields.get('Order Number')!.toUpperCase().replace(/\s+/gu, '') !== number) {
    throw new IndeterminateError(CARRIER, `${PROVIDER} answered for another order`);
  }

  const rows = output.split(ROW_START).slice(1);
  if (rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned too many statuses`);
  const scans: { local: string; index: number; event: CarrierEvent }[] = [];
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const cells = [...row.matchAll(CELL)].map((cell) => textFromHtml(cell[1], 300));
    if (cells.length !== 3) throw new SchemaError(CARRIER, `${PROVIDER} returned a status row of another layout`);
    const [description, location, date] = cells as [string, string, string];
    if (!description) continue;
    const local = wallClock(date);
    const identity = JSON.stringify([local, description, location]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const mapped = statusMap.stage(null, description);
    const worded = mapped ? undefined : classifyWording(description, 'in_transit');
    scans.push({ local, index, event: { local_time: local, description, ...(location ? { location } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' }
        : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) } });
  }
  if (!scans.length) throw new NoHistoryError(CARRIER);
  // Newest first; rows of one moment keep the reverse of the page's oldest-first order.
  const events = scans.sort((a, b) => b.local.localeCompare(a.local) || b.index - a.index).map((scan) => scan.event);
  const newest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time!,
    events,
  };
}
