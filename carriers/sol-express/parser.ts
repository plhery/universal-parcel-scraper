import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { isDayAhead, windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { languageStageStatus } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { solExpressStage } from './status.js';

export const PROVIDER = 'Sol Express';
export const SOL_TRACK = 'https://www.sol-track.com/';
// The tracker's links: 8 to 40 letters and digits with a digit. Its shipping policy gives ECSE and eight digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,40}$/;
const BLOCKED = /<title>\s*(?:Access Denied|Just a moment|Attention Required|Bot Verification)|cf-chl-|cf-turnstile|g-recaptcha/i;
// The estimate's two days, without a year: "November 03 to November 12".
const ESTIMATE = /^([A-Z][a-z]+) (\d{1,2}) to ([A-Z][a-z]+) (\d{1,2})$/;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const CLOCK = /^\d{2}:\d{2}:\d{2} \d{2}\/\d{2}\/\d{4}$/;

export function normalizeSolExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Sol Express numbers are 8 to 40 letters and digits');
  return number;
}

/** The page for one number, on the tracker's own path. */
export function solExpressPage(number: string): string {
  return new URL(encodeURIComponent(number), SOL_TRACK).href;
}

/** The estimate's days, in the year that puts the last one nearest the newest status, while it is still ahead of it. */
function estimateOf(written: string, events: readonly CarrierEvent[]): Partial<WindowEstimate> {
  const [, startMonth, startDay, endMonth, endDay] = ESTIMATE.exec(written) ?? [];
  const newest = events[0]!.local_time!.slice(0, 10), year = Number(newest.slice(0, 4));
  const day = (years: number, month: string | undefined, date: string | undefined) => calendarDay(year + years, MONTHS.indexOf(month ?? '') + 1, Number(date));
  const apart = (date: string) => Math.abs(Date.parse(date) - Date.parse(newest));
  const end = [-1, 0, 1].map(years => day(years, endMonth, endDay)).filter(date => date !== null).sort((a, b) => apart(a) - apart(b))[0];
  if (!end || !isDayAhead(end, events, event => event.local_time)) return {};
  const start = [0, -1].map(years => day(Number(end.slice(0, 4)) - year + years, startMonth, startDay)).find(date => date !== null && date <= end);
  return windowEstimate(start, end);
}

/**
 * The tracker's page for one number: its statuses newest first, each at a
 * wall clock with no zone. The password form, which shows more to the
 * recipient, is not used.
 */
export function parseSolExpress(html: string, raw: string): CarrierResult {
  const number = normalizeSolExpressNumber(raw);
  if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Sol Express returned a verification page');
  const $ = load(html), section = $('main section').filter((_, element) => clean($(element).find('h1').first().text(), 80) === 'Tracking Information');
  if (section.length !== 1) throw new SchemaError(PROVIDER, 'Sol Express returned no tracking information');
  const shown = clean(section.find('div.select-all').first().text(), 80);
  if (shown !== number) throw new IndeterminateError(PROVIDER, 'Sol Express answered for another number');
  const heading = section.children('h2').filter((_, element) => clean($(element).text(), 40) === 'Statuses');
  if (heading.length !== 1) throw new SchemaError(PROVIDER, 'Sol Express changed its statuses heading');
  const list = heading.next('ul');
  if (!list.length) {
    // The page's answer for a number it holds no record of: every parcel it creates gets a first status.
    if (clean(heading.next().text(), 40) === 'No statuses') throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, 'Sol Express returned no status list');
  }
  const rows = list.children('li').toArray();
  if (!rows.length || rows.length > 300) throw new SchemaError(PROVIDER, 'Sol Express returned an unexpected status list');
  const events: CarrierEvent[] = rows.map((row) => {
    const time = $(row).find('time'), written = clean(time.text(), 40), rest = $(row).clone();
    rest.find('time, svg').remove();
    const description = clean(rest.text(), 300);
    const date = CLOCK.test(written) ? DateTime.fromFormat(written, 'HH:mm:ss dd/MM/yyyy', { zone: 'UTC' }) : null;
    if (time.length !== 1 || !date?.isValid || date.toFormat('HH:mm:ss dd/MM/yyyy') !== written || !description) {
      throw new SchemaError(PROVIDER, 'Sol Express returned an invalid dated status');
    }
    const stage = solExpressStage(description);
    return { local_time: date.toFormat("yyyy-MM-dd'T'HH:mm:ss"), description,
      ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) };
  });
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!));
  const newest = events[0]!, stage = solExpressStage(newest.description!);
  const label = section.find('div').filter((_, element) => clean($(element).text(), 40) === 'Estimated delivery').first();
  const estimate = stage && ['delivered', 'returned', 'ready_for_pickup'].includes(stage.stage) ? {} : estimateOf(clean(label.next('div').text(), 60), events);
  return { status: stage ? languageStageStatus(stage.stage) : 'unknown',
    ...(stage ? { current_stage: stage.stage, current_stage_source: stage.source } : {}),
    last_status_text: newest.description, last_update: null, last_update_local: newest.local_time, ...estimate, events };
}
