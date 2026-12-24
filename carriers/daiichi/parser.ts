import { load, type CheerioAPI } from '../../core/transport/html.js';
import type { Element } from 'domhandler';
import { DateTime } from 'luxon';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { daiichiMappedStage, daiichiStage } from './status.js';

export const PROVIDER = 'Daiichi Freight System';
export const CARRIER = 'daiichi';
// A page is about 30 kB.
export const DAIICHI_MAX_BYTES = 512 * 1024;
/** Every branch is in Japan, and the tracker prints its wall clock without a zone. */
export const DAIICHI_ZONE = 'Asia/Tokyo';
// Eleven digits, the last a check digit: the rest divided by seven.
const NUMBER = /^\d{11}$/;
// "11月04日 11時41分 委託": a month, a day and a clock without a year, then the row's step when it names one.
const CLOCK = /^(\d{2})月(\d{2})日 (\d{2})時(\d{2})分(?: (\S.{0,39}))?$/;
// A branch's phone number after its name: "0480(72)3781".
const PHONE = /\s*\d{2,5}[(（-]\d{1,4}[)）-]\d{3,4}$/;
// Bot checks and firewall refusals that could stand in for the page.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required!|Access Denied)|g-recaptcha|h-captcha|The requested URL was rejected|Request Rejected/i;
const NUMBER_HEADING = 'お問合せ番号';
const PARTNER_HEADING = '配達会社';
const NOT_FOUND = '登録情報なし';
const WRONG_NUMBER = '入力番号エラー';
const MAX_ROWS = 41;
// A leap day needs up to four years back.
const YEARS_BACK = 4;

/** A number for Daiichi's tracker: eleven digits with their check digit, printed hyphens removed. */
export function normalizeDaiichiNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw.normalize('NFKC')) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Daiichi Freight inquiry numbers have eleven digits');
  if (!hasMod7CheckDigit(number)) throw new InvalidInputError(PROVIDER, 'The Daiichi Freight inquiry number check digit does not match');
  return number;
}

/**
 * A row's clock and step. The tracker prints a month, a day and a minute without a year: the year
 * is the latest that puts the day no later than the day after the lookup in Japan, and the minute
 * is read in Japan's zone.
 */
function rowClock(text: string, now: number): { time: string; step: string } {
  const match = CLOCK.exec(text);
  if (match) {
    const [month, day] = [Number(match[1]), Number(match[2])];
    const limit = DateTime.fromMillis(now, { zone: DAIICHI_ZONE }).plus({ days: 1 });
    for (let year = limit.year; year >= limit.year - YEARS_BACK; year -= 1) {
      const date = calendarDay(year, month, day);
      if (!date || date > limit.toISODate()!) continue;
      const parsed = zonedTime(`${date} ${match[3]}:${match[4]}`, 'yyyy-MM-dd HH:mm', DAIICHI_ZONE);
      // Only a clock that reads back unchanged is kept: Luxon would roll 24:00 over to the next day.
      if (parsed?.iso.slice(0, 16) === `${date}T${match[3]}:${match[4]}`) return { time: parsed.iso, step: match[5] ?? '' };
      break;
    }
  }
  throw new SchemaError(PROVIDER, 'Daiichi Freight returned an invalid scan time');
}

/**
 * The history: after the number's row, one heading per milestone reached, spanning two rows. The
 * first holds the clock and, on some milestones, the step (`委託`, `配達`); the second the branch
 * or the partner carrier with its phone number. A row is worded by its step, else by its heading.
 * The phone number is not kept. Newest first: a later minute goes first, and rows of one minute
 * keep the tracker's order, reversed.
 */
function eventsOf($: CheerioAPI, rows: Element[], now: number): CarrierEvent[] {
  const events: { at: number; event: CarrierEvent }[] = [];
  for (let index = 0; index < rows.length; index += 2) {
    const heading = $(rows[index]).children('th');
    const cells = $(rows[index]).children('td');
    const branch = rows[index + 1] ? $(rows[index + 1]).children() : null;
    const label = clean(heading.text(), 40);
    if (heading.length !== 1 || cells.length !== 1 || !label || branch?.length !== 1 || !branch.is('td')) {
      throw new SchemaError(PROVIDER, 'Daiichi Freight returned an invalid history row');
    }
    const text = clean(cells.text(), 80);
    // A milestone the consignment has not reached.
    if (!text) continue;
    const { time, step } = rowClock(text, now);
    const description = step || label;
    const location = clean(branch.text(), 120).replace(PHONE, '');
    const staged = daiichiStage(description);
    events.push({ at: Date.parse(time), event: {
      time, ...(location ? { location } : {}), description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  return events.reverse().sort((left, right) => right.at - left.at).map(({ event }) => event);
}

/** The catalog's id of the partner carrier the delivery row names; none for Daiichi itself or a name the catalog does not hold. */
function partnerOf($: CheerioAPI, rows: Element[]): string | undefined {
  const row = rows.findIndex((one) => clean($(one).children('th').text(), 40) === PARTNER_HEADING);
  const named = row < 0 || !rows[row + 1] ? '' : clean($(rows[row + 1]).children('td').text(), 120).replace(PHONE, '');
  const partner = carrierIdFromName(named);
  return partner === CARRIER ? undefined : partner;
}

/**
 * The tracker's page for the numbers asked, `cgi/W3X05IM.php?KEY1=`, which it renders on its
 * server: one block per number, titled with the number, its parcel count and its state, above a
 * table that repeats the number and lists the milestones reached. A number it does not hold gets
 * `登録情報なし` as its state, and one whose check digit is wrong `入力番号エラー`. The parcel
 * count and the branches' phone numbers are not kept.
 */
export function parseDaiichi(html: string, raw: string, now = Date.now()): CarrierResult {
  const number = normalizeDaiichiNumber(raw);
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Daiichi Freight answered with a browser check');
  const $ = load(html);
  $('script, style, noscript').remove();
  const blocks = $('.chaseArea .option');
  if (!blocks.length) {
    if ($('input[name="KEY1"]').length) throw new IndeterminateError(PROVIDER, 'Daiichi Freight returned its search form');
    throw new SchemaError(PROVIDER, 'Daiichi Freight returned a page without a consignment');
  }
  // Only one number is asked.
  if (blocks.length !== 1) throw new SchemaError(PROVIDER, 'Daiichi Freight answered for more than one number');
  const tables = blocks.find('table.tblChase');
  const rows = tables.find('tr').toArray();
  if (tables.length !== 1 || !rows.length || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Daiichi Freight returned an invalid consignment');
  const first = $(rows[0]);
  if (clean(first.children('th').text(), 40) !== NUMBER_HEADING) throw new SchemaError(PROVIDER, 'Daiichi Freight changed its consignment table');
  if (normalizeTrackingNumber(clean(first.children('td').text(), 40)) !== number) {
    throw new IndeterminateError(PROVIDER, 'Daiichi Freight answered for another number');
  }
  const summary = clean(blocks.find('label.title .fontColorRed').text(), 80);
  if (!summary) throw new SchemaError(PROVIDER, 'Daiichi Freight returned a consignment without its state');
  // The table then says so again on a row without a heading.
  if (summary === NOT_FOUND) throw new NotFoundError(PROVIDER, 'Daiichi Freight has no consignment for this number');
  if (summary === WRONG_NUMBER) {
    throw new InvalidInputError(PROVIDER, 'Daiichi Freight does not issue this inquiry number', { reason: 'wrong_number' });
  }

  const events = eventsOf($, rows.slice(1), now);
  const newest = events[0];
  // The title's state is the result's status when the map lists it; otherwise the newest staged row decides.
  const listed = daiichiMappedStage(summary);
  const scanned = events.find((event) => event.stage);
  const stage = (listed ?? scanned?.stage) as Stage | undefined;
  const source = listed ? 'carrier_map' : scanned?.stage_source;
  if (!newest && !listed) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const delivered = stage === 'delivered' && newest?.stage === 'delivered' && typeof newest.time === 'string' ? newest.time : null;
  const partner = partnerOf($, rows.slice(1));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source ?? 'carrier_map' } : {}),
    last_status_text: summary,
    last_update: typeof newest?.time === 'string' ? newest.time : null,
    expected_delivery: null,
    ...(delivered ? { delivered_at: delivered } : {}),
    ...(partner ? { delivery_carrier: partner } : {}),
    timezone: DAIICHI_ZONE,
    ...(newest ? {} : { summary_only: true }),
    events,
  };
}
