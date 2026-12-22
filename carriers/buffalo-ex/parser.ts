import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, InputRequiredError, InvalidInputError, NoHistoryError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { buffaloStage, statusMap } from './status.js';

export const PROVIDER = 'BUFFALO';
// A result page is about 45 KB; a long history adds about 1.5 KB a row.
export const BUFFALO_MAX_BYTES = 1_000_000;
// What the form's order field takes: BUFFALO's order number, or the sender's number it calls the custom number.
const NUMBER = /^[A-Z0-9]{6,25}$/;
const MAX_WAYBILLS = 20;
const MAX_ROWS = 300;
// `2024-05-21 08:20(GMT+2) Tuesday`: the clock with the offset the row's system keeps, China's or South Africa's.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))? ?\(GMT([+-])(\d{1,2})(?::?(\d{2}))?\)(?: [A-Za-z]{6,9})?$/;
// The page's answer for a number it has no history for under these digits.
const NO_TRACE = /^Sorry, no trace information was found for this waybill\. Please verify the waybill number or the last 4 digits of the recipient's phone number/;
const RATE = /too many|too frequent|frequently|try again later/i;
// Huawei Cloud's firewall page in place of the tracker.
const BLOCKED = /您的请求疑似攻击行为|<title>\s*(?:418|403|Access Denied|Request Rejected)/i;
// The depot or warehouse a row names: `Receive in [PretoriaDC]`, `BUFFALO [PretoriaDC] received`, `Pack completed in [JHBDC][…]`.
const PLACE = /^(?:Receive in |Pack completed in |Transit to BUFFALO |Scanned in at BUFFALO China warehouse: ?|BUFFALO |Returned to BUFFALO warehouse)\[([^\]]{1,40})\]/i;

/** The number the form takes, in upper case without separators. */
export function normalizeBuffaloNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'BUFFALO numbers are 6 to 25 letters and digits');
  return number;
}

export function isBuffaloBlocked(html: string): boolean {
  return BLOCKED.test(html.slice(0, 64_000));
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** A row's clock as an instant with the offset it states. */
function instant(text: string): string {
  const match = CLOCK.exec(text);
  if (!match) return invalid('BUFFALO returned a row with a time in a form it is not read in');
  const [, year, month, day, hour, minute, second = '00', sign, hours, minutes = '00'] = match;
  if (Number(hours) > 14 || Number(minutes) > 59) return invalid('BUFFALO returned a row with an impossible offset');
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}${sign}${hours!.padStart(2, '0')}:${minutes}`;
  const parsed = DateTime.fromISO(iso, { setZone: true });
  if (!parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== iso.slice(0, 19)) return invalid('BUFFALO returned a row with an impossible time');
  return iso;
}

/** The notices the page shows beside its form, by their kind: the second class, or none. */
function notices($: ReturnType<typeof load>): { kind: string; text: string }[] {
  return $('form .tracking_tips').toArray().flatMap((node) => {
    const tip = $(node);
    const text = clean(tip.text(), 300);
    if (!text || /display\s*:\s*none/i.test(tip.attr('style') ?? '') || tip.attr('hidden') !== undefined) return [];
    const kinds = (tip.attr('class') ?? '').split(/\s+/).filter((name) => name && name !== 'tracking_tips');
    return [{ kind: kinds[0] ?? '', text }];
  });
}

/**
 * The tracker's reply to its form: an Element-styled list with one item per order the number
 * names, its header `Order No:` and `Custom No:` and its timeline, newest first. The page shows
 * the same notice for an unknown number and for wrong phone digits, which asks for the digits
 * again (`phone_digits_mismatch`). Proof-of-delivery images and the customs number are not read.
 */
export function parseBuffaloPage(html: string, raw: string): CarrierResult {
  const number = normalizeBuffaloNumber(raw);
  const $ = load(html);
  if ($('.buffalo_tracking_wrapper').length !== 1 || $('form').length === 0) {
    if (isBuffaloBlocked(html)) throw new ChallengeError(PROVIDER, 'BUFFALO answered with its firewall page');
    return invalid('BUFFALO returned a page without its tracking form');
  }
  for (const { kind, text } of notices($)) {
    if (kind === 'tracking_captcha_tip') throw new ChallengeError(PROVIDER, 'BUFFALO refused the code on its tracking form', { reason: 'captcha_refused' });
    if (kind === 'tracking_turnstile_tip') throw new ChallengeError(PROVIDER, 'BUFFALO refused its Turnstile check', { reason: 'verification_unfinished' });
    if (kind === '' && NO_TRACE.test(text)) {
      throw new InputRequiredError(PROVIDER, 'phoneDigits', 'BUFFALO shows no history for this number with these phone digits', { reason: 'phone_digits_mismatch' });
    }
    if (kind === 'tracking_error_tip' && RATE.test(text)) throw new RateLimitedError(PROVIDER);
    // Informational notices, such as that no one delivers on Sundays.
    if (kind === 'paiSongTip') continue;
    return invalid('BUFFALO showed a notice the adapter does not read');
  }
  const items = $('.buffalo_tracking_wrapper .el-collapse > .el-collapse-item').toArray();
  if (!items.length) return invalid('BUFFALO returned neither a history nor a notice');
  if (items.length > MAX_WAYBILLS) return invalid('BUFFALO returned too many orders');
  const orders = items.map((node) => {
    const item = $(node);
    const heads = item.find('.el-collapse-item__header .buffalo_tracking_item_title h5').toArray().map((h) => clean($(h).text(), 80));
    const order = /^Order No: ?([A-Z0-9-]{6,40})$/.exec(heads.find((h) => h.startsWith('Order No')) ?? '')?.[1];
    const custom = /^Custom No: ?([A-Z0-9-]{4,40})$/.exec(heads.find((h) => h.startsWith('Custom No')) ?? '')?.[1];
    if (!order) return invalid('BUFFALO returned an order without its number');
    return { item, order: normalizeTrackingNumber(order), custom: custom ? normalizeTrackingNumber(custom) : '' };
  });
  const matching = orders.filter(({ order, custom }) => order === number || custom === number);
  if (matching.length !== 1) return invalid(matching.length ? 'BUFFALO returned the number more than once' : 'BUFFALO returned another order');
  const { item, order } = matching[0]!;
  const timelines = item.find('.el-collapse-item__content > ul.el-timeline');
  if (timelines.length > 1) return invalid('BUFFALO returned more than one timeline for an order');
  const rows = timelines.children('li.el-timeline-item').toArray();
  if (rows.length > MAX_ROWS) return invalid('BUFFALO returned too many rows');
  const events = rows.map((node): CarrierEvent => {
    const row = $(node);
    const stamp = row.find('.el-timeline-item__timestamp');
    const body = row.find('.el-timeline-item__content .el-card__body');
    const description = clean(body.text(), 500);
    if (stamp.length !== 1 || body.length !== 1 || !description) return invalid('BUFFALO returned an incomplete row');
    const classified = buffaloStage(description);
    const location = clean(PLACE.exec(description)?.[1], 40);
    return {
      time: instant(clean(stamp.text(), 60)), description, ...(location ? { location } : {}),
      ...(classified ? { stage: classified.stage, stage_source: classified.source } : {}),
    };
  });
  // The order number stands for the custom number the reader gave.
  const canonical = order !== number ? { canonical_tracking_number: order } : {};
  if (!events.length) throw new NoHistoryError(PROVIDER, 'BUFFALO lists the order without a row', { reason: 'listed' });
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const newest = events[0]!;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: null,
    ...(stage === 'delivered' ? { delivered_at: lead!.time! } : {}),
    ...canonical,
    events,
  };
}
