/**
 * Global Business's tracker at vip.global-business.com.tw/tracking/, an ASP.NET page whose form posts the number back
 * to itself with the page's view state. It answers the same page with the number in the search box and one of two
 * blocks: the results, headed with the number, and a table of statuses and times newest first; or a no-data message.
 *
 * The results block has a place for an outsourced courier's number (T-Cat, Hsinchu or SF Express), which no public
 * parcel has shown. It is not read.
 */
import { load } from '../../core/transport/html.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { globalBusinessStage } from './status.js';

export const PROVIDER = 'Global Business';
export const GLOBAL_BUSINESS_ORIGIN = 'https://vip.global-business.com.tw';
/** The tracking page, which gives the form and takes it back. */
export const GLOBAL_BUSINESS_TRACKING = `${GLOBAL_BUSINESS_ORIGIN}/tracking/`;
export const GLOBAL_BUSINESS_MAX_BYTES = 512 * 1024;
// The sample label's consignment note number is ten digits; the pickup order number's length is not known.
const NUMBER = /^\d{6,20}$/;
const VIEW_STATE = /^[A-Za-z0-9+/=]{8,20000}$/;
const GENERATOR = /^[0-9A-F]{8}$/;
const STAMP = /^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const MAX_ROWS = 200;
const NO_DATA = '查無此筆資料';
// Bot checks and block pages a CDN or firewall could put in place of the page.
const BLOCKED = /_cf_chl_opt|cf-turnstile|g-recaptcha|h-captcha|_Incapsula_Resource|AwsWafIntegration|awswaf\.com|<title>\s*(?:Just a moment|Attention Required|Access Denied|403 Forbidden)/i;

/** The page's hidden fields, which its form posts back with the number. */
export interface GlobalBusinessForm {
  readonly viewState: string;
  readonly generator: string;
  readonly validation: string;
}

/** A Global Business consignment note or pickup order number: its digits, without spaces and hyphens. */
export function normalizeGlobalBusinessNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 20 digits`);
  return number;
}

function invalid(message: string): never {
  throw new SchemaError(PROVIDER, message);
}

function blocked(body: string): void {
  if (BLOCKED.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
}

/** The tracking page's hidden fields. */
export function parseGlobalBusinessForm(body: string): GlobalBusinessForm {
  const $ = load(body);
  const field = (id: string) => $(`form input#${id}`).first().attr('value') ?? '';
  const form = { viewState: field('__VIEWSTATE'), generator: field('__VIEWSTATEGENERATOR'), validation: field('__EVENTVALIDATION') };
  if (VIEW_STATE.test(form.viewState) && GENERATOR.test(form.generator) && VIEW_STATE.test(form.validation)
    && $('form input#txtQueryValue').length === 1) return form;
  blocked(body);
  return invalid(`${PROVIDER} returned a tracking page without its form`);
}

/** The form the page posts for a number: its hidden fields, the search box and the search button. */
export function globalBusinessRequest(form: GlobalBusinessForm, number: string): string {
  return new URLSearchParams({ __VIEWSTATE: form.viewState, __VIEWSTATEGENERATOR: form.generator, __EVENTVALIDATION: form.validation,
    txtQueryValue: number, btnQuery: '查詢貨件狀態' }).toString();
}

/** A row's time as a wall clock: the page writes Taiwan's clock without a zone. */
function wallClock(text: string): string {
  const parts = STAMP.exec(text);
  const [year, month, day, hour, minute, second] = parts
    ? parts.slice(1).map((part) => Number(part ?? 0)) as [number, number, number, number, number, number] : [0, 0, 0, 0, 0, 0];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (!parts || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || hour > 23 || minute > 59
    || second > 59) {
    invalid(`${PROVIDER} returned an unreadable time`);
  }
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}${parts[6] ? `:${pad(second)}` : ''}`;
}

/** The parcel's statuses, read from the results block for the whole number. */
export function parseGlobalBusinessReply(body: string, raw: string): CarrierResult {
  const number = normalizeGlobalBusinessNumber(raw);
  const $ = load(body);
  const echoed = (value: string | undefined) => (value ?? '').replace(/[\s-]+/gu, '');
  const results = $('section#divResults');
  if (!results.length) {
    const noData = $('section#divNoData');
    if (noData.length) {
      if (!noData.text().includes(NO_DATA)) invalid(`${PROVIDER} returned an unknown message`);
      // The page says no data without the number: the search box keeps the one it looked up.
      if (echoed($('form input#txtQueryValue').first().attr('value')) !== number) {
        throw new IndeterminateError(PROVIDER, `${PROVIDER} said another number has no data`);
      }
      throw new NotFoundError(PROVIDER);
    }
    blocked(body);
    // The page without either block: its error message, or a lookup it did not run.
    if ($('form input#txtQueryValue').length) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
    return invalid(`${PROVIDER} returned no tracking page`);
  }
  if (results.length !== 1) invalid(`${PROVIDER} returned more than one result`);
  if (echoed(clean(results.find('#lblScanCode').first().text(), 64)) !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }

  const rows = results.find('table.qs-status-table > tbody > tr').toArray();
  if (rows.length > MAX_ROWS) invalid(`${PROVIDER} returned too many rows`);
  const read = rows.map((row): CarrierEvent => {
    const cells = $(row).children('td');
    if (cells.length !== 2) invalid(`${PROVIDER} returned an unknown row`);
    const description = clean(cells.eq(0).text(), 200);
    if (!description) invalid(`${PROVIDER} returned a row without its status`);
    const staged = globalBusinessStage(description);
    return {
      local_time: wallClock(clean(cells.eq(1).text(), 40)), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
  });
  if (!read.length) throw new NoHistoryError(PROVIDER);
  // Newest first by the wall clock, then as the page lists them.
  const events = read.map((event, index) => ({ event, index }))
    .sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index).map(({ event }) => event);

  const newest = events[0]!;
  const staged = globalBusinessStage(newest.description ?? '');
  return {
    status: staged ? languageStageStatus(staged.stage) : 'unknown',
    ...(staged ? { current_stage: staged.stage, current_stage_source: staged.source } : {}),
    last_status_text: newest.description,
    last_update: null,
    last_update_local: newest.local_time!,
    expected_delivery: null,
    events,
  };
}
