import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { Element } from 'domhandler';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { cupostMappedStage, cupostStage, statusMap } from './status.js';

export const PROVIDER = 'cupost';
// A result page is about fifty kilobytes, most of it the site's menus and scripts.
export const CUPOST_MAX_BYTES = 512 * 1024;

// Invoice numbers are digits: ten for older domestic waybills, up to thirteen for other services.
const NUMBER = /^\d{10,13}$/;
// Bot checks a CDN or firewall could put in place of the page.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected)|requested URL was rejected|g-recaptcha|AwsWafIntegration|awswaf\.com/i;
// The page's only answer for a number it has no parcel under, which does not repeat the number.
const NOT_FOUND = '배송조회 결과가 없습니다.';
// A number as the page prints it: ten to twenty digits, with or without hyphens or spaces.
const SHOWN_NUMBER = /^(?:\d[ -]?){9,19}\d$/;
// A scan's clock: the day, a line break, then the time to the minute or the second.
const SCAN_CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
// The clock of the store's acceptance, to the minute.
const ACCEPTED_CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ([01]\d|2[0-3]):([0-5]\d)$/;
// The page's name for its first step, which the acceptance at the store completes.
export const STORE_ACCEPTANCE = '접수완료';
// A run of nine or more digits, with separators between them, as phone numbers are written.
const PHONE = /(?<!\d)\+?\d(?:[\s().-]{0,2}\d){8,}(?!\d)/g;
// A place that names a person: a masked name or a driver (기사).
const PERSON = /[*＊]|기사/;
const MAX_ROWS = 300;
const MAX_EVENTS = 100;

/** A CUpost invoice number: ten to thirteen digits, as the tracker takes them. */
export function normalizeCupostNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'CUpost invoice numbers are ten to thirteen digits');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** A wall clock without a zone, checked against the calendar. */
function wallClock(match: RegExpExecArray | null): string | null {
  const day = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  return match && day ? `${day}T${match[4]}:${match[5]}:${match[6] ?? '00'}` : null;
}

/** A place without phone numbers; a place that names a person is dropped. */
function place(value: string): string {
  const name = clean(value.replace(PHONE, ' ').replace(/\(\s*\)/g, ' '), 80);
  return !name || PERSON.test(name) ? '' : name;
}

/** The name the header shows under 받는 분 (recipient) or 보내는 분 (sender), masked as the page masks it. */
function party($: CheerioAPI, result: Cheerio<Element>, label: string): string {
  const heading = result.find('.box-row span').filter((_, element) => clean($(element).text(), 20) === label).first();
  const name = clean(heading.next().find('.tracking-name').first().text(), 80);
  return /\p{L}/u.test(name) ? name : '';
}

/** The numbers the result prints in its header rows, normalized. */
function shownNumbers($: CheerioAPI, result: Cheerio<Element>): string[] {
  return result.find('.box-row span').toArray()
    .map((element) => clean($(element).text(), 64))
    .filter((text) => SHOWN_NUMBER.test(text))
    .map((text) => normalizeTrackingNumber(text));
}

/**
 * The acceptance at the store the header shows beside the number: its clock to the minute and the
 * store, which an older page labelled 접수일자, 접수시간 and 점포명. A store the page masks is left out.
 */
function storeAcceptance(result: Cheerio<Element>): CarrierEvent | null {
  const store = result.find('.tracking-store');
  if (store.length > 1) return invalid('CUpost returned a parcel with several stores');
  const clock = wallClock(ACCEPTED_CLOCK.exec(clean(store.prevAll('span').first().text(), 40)));
  if (!clock) return null;
  const location = place(clean(store.text(), 80));
  const stage = cupostMappedStage(STORE_ACCEPTANCE);
  return { local_time: clock, description: STORE_ACCEPTANCE, ...(location ? { location } : {}),
    ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
}

/** The scans the result lists, each with its clock, step and place; the phone beside a place is never read. */
function scans($: CheerioAPI, list: Cheerio<Element>): CarrierEvent[] {
  const rows = list.children('li').toArray();
  if (rows.length > MAX_ROWS) return invalid('CUpost returned too many scans');
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    const date = $(row).find('.tracking-result-detail-date');
    const title = $(row).find('.tracking-result-detail-title');
    if (date.length !== 1 || title.length !== 1) return invalid('CUpost returned an invalid scan');
    // The day and the time stand on two lines.
    date.find('br').replaceWith(' ');
    const clock = wallClock(SCAN_CLOCK.exec(clean(date.text(), 40)));
    if (!clock) return invalid('CUpost returned an invalid scan clock');
    const description = clean(title.text(), 120);
    if (!description) return invalid('CUpost returned a scan without its step');
    const location = place(clean($(row).find('.tracking-result-detail-name').first().text(), 120));
    const key = JSON.stringify([clock, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = cupostStage(description);
    events.push({ local_time: clock, description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  return events;
}

/**
 * Reads the page `www.cupost.co.kr/postbox/delivery/allResult.cupost?invoice_no=` draws for one
 * number. A parcel's header prints its number, CUpost's status, the clock of its acceptance and
 * the store; its list holds the scans, oldest first while the delivering network relays them and
 * newest first in CUpost's own summary. The page's message 배송조회 결과가 없습니다 is a number it
 * has no parcel under. The goods, the payment and phones are never read.
 */
export function parseCupostPage(html: string, raw: string): CarrierResult {
  const number = normalizeCupostNumber(raw);
  const $ = load(html);
  const result = $('.tracking-result');
  if (result.length !== 1) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'CUpost answered with a browser check');
    return invalid('CUpost returned a page without its tracking result');
  }
  const shown = shownNumbers($, result);
  const list = result.find('ul.tracking-result-detail');
  if (!shown.length) {
    const message = result.find('.tracking-list-none .tracking-list-message');
    if (!list.length && message.length === 1 && clean(message.text(), 100) === NOT_FOUND) throw new NotFoundError(PROVIDER);
    return invalid('CUpost returned a result without its number or its empty answer');
  }
  if (shown.some((value) => value !== number)) throw new IndeterminateError(PROVIDER, 'CUpost answered for another number');
  if (list.length > 1) return invalid('CUpost returned several scan lists');

  const listed = list.length ? scans($, list) : [];
  // The relayed scans come oldest first and the summary newest first: turned newest first, then
  // sorted stably by clock, so scans of one clock keep their order.
  if (listed.length > 1 && listed[0]!.local_time! < listed.at(-1)!.local_time!) listed.reverse();
  const accepted = storeAcceptance(result);
  const events = [...listed, ...(accepted ? [accepted] : [])]
    .sort((left, right) => (left.local_time! < right.local_time! ? 1 : left.local_time! > right.local_time! ? -1 : 0));
  if (!events.length) throw new NoHistoryError(PROVIDER, 'CUpost lists the parcel without a scan', { reason: 'listed' });

  // CUpost's own status for the parcel, one of its four steps, stands when the newest scan has no stage.
  const status = cupostMappedStage(clean(result.find('.tracking-status').first().text(), 40));
  const lead = events[0]!.stage || !status ? leadingScan(events, statusMap) : undefined;
  const stage = (lead?.stage ?? status) as Stage | undefined;
  const sender = party($, result, '보내는 분');
  const recipient = party($, result, '받는 분');
  const service = clean(result.find('.tracking-badge').first().text(), 40);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: events[0]!.description!,
    last_update: null,
    last_update_local: events[0]!.local_time!,
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
