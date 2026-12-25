/**
 * ShunBang Express's tracker, tracking.kjy.com. Its form opens `/track_kjy?xfc=<code>&shipment=<numbers>`, which the
 * server draws with one item per number in `#all`. The item names its number in the title of `p.text-uppercase`, or
 * of `p.text-uppercase-nono` beside the notice "We can't find any information about your single number" when the
 * tracker holds nothing for it. A found item lists its rows newest first in English (`.yqcr-details-english dd`: a
 * `time` to the minute and a `p`), and its copy text (`textarea.contents`) repeats them to the second after its status
 * code (`parcel_status：`) and destination country (`dest：`). A hidden field holds the number its More info shows as
 * `TrackingNo` beside the last-mile carrier. The origin country, the transit days, the order number and the Chinese
 * rows are not read.
 */
import { load } from '../../core/transport/html.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'ShunBang Express';
// A page of one item is about 60 kB; a long history adds a few hundred bytes a row.
export const SHUNBANG_MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
// The tracker takes customer, partner and channel numbers; taken here as one number of 5 to 40 letters, digits and
// hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-05-30 19:53" on the rows, "2026-05-30 19:53:27" in the copy text.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/;
const COPY_ROW = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) (.*)$/;
// The number of the carrier that delivers: a postal or a DHL one on the samples.
const LAST_MILE = /^(?=[A-Z]*\d)[A-Z0-9]{8,40}$/;
// The notice for a number the tracker holds nothing for.
const NOT_FOUND = "We can't find any information about your single number";
// A firewall's, CDN's or bot check's page in place of the tracker's, which can come back with HTTP 200.
const BLOCKED = /<title>\s*(?:Request Rejected|Access Denied|Attention Required|Just a moment|Web Page Blocked|Bot Verification)|requested URL was rejected|_cf_chl_opt|cf-turnstile|g-recaptcha|acw_sc__v2|aliyun_waf|waf\.tencent/i;
// The item's status codes, with the stage each gives (statuses.json). Rows take the shared wording rules.
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** Whether a page is a firewall's or bot check's in place of the tracker's. */
export const isBlockedPage = (html: string) => BLOCKED.test(html.slice(0, 64_000));

/** A ShunBang number, upper case and without spaces. */
export function normalizeShunBangNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock, calendar-checked. The page writes no zone, and rows are written in several countries. */
function wallClock(text: string): string {
  const match = CLOCK.exec(text);
  const day = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  if (!match || !day || Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6] ?? 0) > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return `${day}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** The item's copy text: its status code, destination and rows to the second, newest first. */
function copyText(text: string) {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const field = (name: string) => lines.find((line) => line.startsWith(`${name}：`))?.slice(name.length + 1).trim() ?? '';
  // The first row follows the origin country on its line.
  const rows = lines.map((line) => COPY_ROW.exec(line.replace(/^Origin：[A-Z]{0,3}/, '')))
    .filter((match): match is RegExpExecArray => Boolean(match)).map((match) => ({ clock: match[1]!, text: clean(match[2], 500) }));
  return { code: field('parcel_status'), destination: field('dest'), rows };
}

/** The tracker's page for one number: the item's rows newest first, on their wall clocks. */
export function parseShunBangPage(html: string, raw: string): CarrierResult {
  const number = normalizeShunBangNumber(raw);
  const $ = load(html);
  const all = $('#all');
  if (all.length !== 1) {
    if (isBlockedPage(html)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its results`);
  }
  const items = all.find('.tracklist-item').toArray().map((node) => $(node));
  if (!items.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not look the number up`);
  // Each item names the number it answers.
  const named = items.map((item) => ({ item, title: item.find('p.text-uppercase, p.text-uppercase-nono').first() }));
  const mine = named.filter(({ title }) => squeeze(title.attr('title') ?? '') === number);
  if (!mine.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  if (mine.length > 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered with several items for the number`);
  const { item, title } = mine[0]!;
  if (title.hasClass('text-uppercase-nono')) {
    const notice = clean(item.find('.error_cell').text(), 300);
    if (notice === NOT_FOUND) throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }

  const shown = item.find('.yqcr-details-english dl.des-block > dd').toArray();
  if (shown.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
  const copy = copyText(item.find('textarea.contents').first().text());
  // The copy text gives the same rows to the second; its clocks are taken when it lists them alike.
  const seconds = copy.rows.length === shown.length;
  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  for (const [index, row] of shown.entries()) {
    const description = clean($(row).find('p').first().text(), 500);
    const minute = clean($(row).find('time').first().text(), 40);
    if (!description) throw new SchemaError(PROVIDER, `${PROVIDER} returned a row without an event`);
    const copied = seconds ? copy.rows[index] : undefined;
    const local = wallClock(copied && copied.clock.startsWith(minute) && copied.text === description ? copied.clock : minute);
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ index, event: { local_time: local, description,
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one clock keep the page's order, the first the newest.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  // The item's status code, where statuses.json gives it a stage, says more than the newest row.
  const coded = CODES.get(copy.code);
  const lead = coded ? undefined : leadingScan(events, STATUS_MAP);
  const stage = coded ?? lead?.stage as Stage | undefined;
  const destination = /^[A-Z]{2}$/.test(copy.destination) ? copy.destination : undefined;
  const lastMile = squeeze(item.find('input.more_info_trackNo').first().attr('value') ?? '');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: coded ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(LAST_MILE.test(lastMile) && lastMile !== number ? { delivery_tracking_number: lastMile } : {}),
    events,
  };
}
