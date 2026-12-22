/**
 * SpedireComodo's tracking page. The page carries an anti-forgery token bound to a cookie, and its
 * script posts the order number with that token to `/Tracking/_GetTracking`, which answers with
 * the tracking block: the order number, its milestones, its rows newest first, each a wall clock
 * and a status, and the service. An order it does not hold gets "Spedizione non trovata" naming
 * the number.
 *
 * The block names the sender's and the recipient's towns and postcodes, and its script the
 * order's key for printing its label. None of it is read.
 */
import { load } from '../../core/transport/html.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { spedireComodoStage } from './status.js';

export const PROVIDER = 'SpedireComodo';
export const SPEDIRECOMODO_ORIGIN = 'https://www.spedirecomodo.it';
/** The tracking page, which gives the form's token. */
export const SPEDIRECOMODO_PAGE = `${SPEDIRECOMODO_ORIGIN}/Tracking/GetTracking`;
/** What the tracking page's script posts the number to. */
export const SPEDIRECOMODO_TRACKING = `${SPEDIRECOMODO_ORIGIN}/Tracking/_GetTracking`;
export const SPEDIRECOMODO_MAX_BYTES = 512 * 1024;
// Its search page describes the order number as seven digits and a letter; this keeps a margin.
const NUMBER = /^\d{6,9}[A-Z]$/;
const TOKEN = /^[A-Za-z0-9_-]{20,400}$/;
const STAMP = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/;
const MAX_ROWS = 200;
// Bot checks and block pages a CDN or firewall could put in place of the page.
const BLOCKED = /_cf_chl_opt|cf-turnstile|g-recaptcha|h-captcha|_Incapsula_Resource|AwsWafIntegration|awswaf\.com|<title>\s*(?:Just a moment|Attention Required|Access Denied|403 Forbidden)/i;

/** A SpedireComodo order number in upper case, without spaces or separators. */
export function normalizeSpedireComodoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} order numbers are digits and a letter`);
  return number;
}

function invalid(message: string): never {
  throw new SchemaError(PROVIDER, message);
}

/** The tracking page's anti-forgery token. */
export function parseSpedireComodoForm(body: string): string {
  const token = load(body)('input[name="__RequestVerificationToken"]').first().attr('value') ?? '';
  if (TOKEN.test(token)) return token;
  if (BLOCKED.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
  return invalid(`${PROVIDER} returned a tracking page without its form's token`);
}

/** A row's time as a wall clock. */
function wallClock(text: string): string {
  const parts = STAMP.exec(text);
  const [day, month, year, hour, minute] = parts ? parts.slice(1).map(Number) as [number, number, number, number, number] : [0, 0, 0, 0, 0];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (!parts || date.getUTCDate() !== day || date.getUTCMonth() !== month - 1 || hour > 23 || minute > 59) {
    invalid(`${PROVIDER} returned an unreadable time`);
  }
  return `${parts[3]}-${parts[2]}-${parts[1]}T${parts[4]}:${parts[5]}`;
}

/** The order's status and rows, read from the tracking block for the whole order number. */
export function parseSpedireComodo(body: string, raw: string): CarrierResult {
  const number = normalizeSpedireComodoNumber(raw);
  const $ = load(body);
  const cards = $('.card.tracking');
  if (cards.length !== 1) {
    if (BLOCKED.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
    invalid(`${PROVIDER} returned no tracking block`);
  }
  const title = cards.find('.tracking-title').first();
  const shown = normalizeTrackingNumber(clean(title.children('span').first().text(), 40));
  if (!shown) {
    const missing = cards.find('.your-order').filter((_, node) => /Spedizione non trovata/i.test($(node).text()));
    if (!missing.length) invalid(`${PROVIDER} returned a tracking block without its order`);
    if (normalizeTrackingNumber(clean(missing.find('.tracking-sub-text b').first().text(), 40)) !== number) {
      throw new IndeterminateError(PROVIDER, `${PROVIDER} said another order was not found`);
    }
    throw new NotFoundError(PROVIDER);
  }
  if (shown !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another order`);

  // Each row is a time and a status, newest first.
  const rows = cards.find('.tracking-event').children('div').toArray()
    .filter((node) => $(node).children('span.tracking-status-text').length > 0);
  if (rows.length > MAX_ROWS) invalid(`${PROVIDER} returned too many rows`);
  const read = rows.map((row): CarrierEvent => {
    const stamp = clean($(row).children('span.tracking-date').not('.tracking-status-text').first().text(), 40);
    const description = clean($(row).children('span.tracking-status-text').first().text(), 200);
    if (!description) invalid(`${PROVIDER} returned a row without its status`);
    const staged = spedireComodoStage(description);
    return {
      local_time: wallClock(stamp), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
  });
  if (!read.length) throw new NoHistoryError(PROVIDER);
  // Newest first by the wall clock, then as the page lists them.
  const events = read.map((event, index) => ({ event, index }))
    .sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index).map(({ event }) => event);

  const newest = events[0]!;
  const staged = spedireComodoStage(newest.description ?? '');
  const service = clean(cards.find('.courier-div .tracking-courier-title i').first().text(), 80);
  return {
    status: staged ? languageStageStatus(staged.stage) : 'unknown',
    ...(staged ? { current_stage: staged.stage, current_stage_source: staged.source } : {}),
    last_status_text: newest.description,
    last_update: null,
    last_update_local: newest.local_time!,
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    events,
  };
}
