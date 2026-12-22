import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { SCS_EXPRESS_MAP, scsExpressStage } from './status.js';

export const PROVIDER = 'SCS Express';
export const CARRIER = 'scs-express';
// One job's page is a few kilobytes.
export const SCS_EXPRESS_MAX_BYTES = 512 * 1024;
// No SCS Express number has been seen, so any job-like number is asked: letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const TIME = /^(\d{1,2})(\d{2})$/;
const MAX_ROWS = 500;
// Bot checks a CDN or a cloud firewall could put in place of the page.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access denied)|g-recaptcha|hcaptcha/i;
// Who took a delivered parcel, as a delivery line can name them.
const RECEIVER = /\s*[,;:.\-–]?\s*\b(?:(?:signed|received|collected|accepted)(?:\s+for)?\s+by|signatory|signature|pod)\b.*$/i;
const HEADER = ['DATE', 'TIME', 'LOCATION', 'STATUS'];

/** A number SCS Express's tracker can be asked for, without spaces or hyphens. */
export function normalizeScsExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'SCS Express numbers are six to thirty letters and digits');
  return number;
}

/** A scan's wall clock, from the page's day/month/year date and its four-digit time. */
function clock(date: string, time: string): string {
  const day = DATE.exec(date);
  const minute = TIME.exec(time);
  const wall = day && minute ? DateTime.fromObject({ year: Number(day[3]), month: Number(day[2]), day: Number(day[1]),
    hour: Number(minute[1]), minute: Number(minute[2]) }, { zone: 'UTC' }) : null;
  // Luxon rejects a day or hour out of range, so only a real calendar clock is kept.
  if (!wall?.isValid) throw new SchemaError(PROVIDER, 'SCS Express returned an invalid scan time');
  return wall.toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

/**
 * The page `listpods.php` answers: under "Tracking Result", a table per job named "JOBNO:", with
 * its manifest and its scans (date, time, station, status), oldest first. Only the job whose
 * number is the whole number asked is read; the manifest never is. A page saying "No Record" alone
 * is the tracker's answer for a number it does not know, the only not-found; "Error!" is its
 * answer to a request without a form.
 */
export function parseScsExpress(html: string, raw: string): CarrierResult {
  const number = normalizeScsExpressNumber(raw);
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'SCS Express answered with a browser check');
  const $ = load(html);
  const text = clean($('body').text(), 2000);
  const jobs = $('td').toArray().filter((cell) => /^JOBNO:/.test(clean($(cell).text(), 100)));
  if (!jobs.length) {
    if (clean($('title').text()) === 'SCS Online Tracking' && /^SCS Online Tracking No Record Back$/.test(clean($.root().text(), 200))) {
      throw new NotFoundError(PROVIDER, 'SCS Express has no job under this number');
    }
    if (/^Error!$/.test(text)) throw new SchemaError(PROVIDER, 'SCS Express refused the lookup request');
    throw new SchemaError(PROVIDER, 'SCS Express returned an unknown page');
  }
  const bound = jobs.filter((cell) => normalizeTrackingNumber(clean($(cell).text(), 100).replace(/^JOBNO:/, '')) === number);
  // A page without the job asked, about other jobs or several under the number, says nothing sure about it.
  if (!bound.length) throw new IndeterminateError(PROVIDER, 'SCS Express did not answer for the job asked');
  if (bound.length > 1) throw new IndeterminateError(PROVIDER, 'SCS Express holds several jobs under the number');
  const job = $(bound[0]).closest('table');
  const header = job.find('tr').filter((_, row) => {
    const cells = $(row).children('td').toArray().map((cell) => clean($(cell).text(), 20).toUpperCase());
    return cells.length === HEADER.length && cells.every((cell, index) => cell === HEADER[index]);
  });
  if (header.length > 1) throw new SchemaError(PROVIDER, 'SCS Express returned several scan tables for the job');
  const rows = header.length ? header.nextAll('tr').toArray() : [];
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'SCS Express returned an oversized history');
  const seen = new Set<string>();
  const read = rows.flatMap((row, index) => {
    const cells = $(row).children('td').toArray().map((cell) => clean($(cell).text(), 300));
    if (cells.length !== HEADER.length) throw new SchemaError(PROVIDER, 'SCS Express returned an incomplete scan');
    const [date, time, place, status] = cells as [string, string, string, string];
    const local = clock(date, time);
    const description = clean(/^delivered\b/i.test(status) ? status.replace(RECEIVER, '') : status, 300);
    const location = /[\p{L}\p{N}]/u.test(place) ? clean(place, 120) : '';
    const key = JSON.stringify([local, location, description]);
    // A row without wording says nothing, and a repeated one is read once.
    if (!description || seen.has(key)) return [];
    seen.add(key);
    return [{ local, location, description, index }];
  });
  if (!read.length) throw new NoHistoryError(PROVIDER);
  // The page lists scans oldest first; equal clocks keep the page's order.
  read.sort((left, right) => (left.local < right.local ? 1 : left.local > right.local ? -1 : right.index - left.index));
  const events: CarrierEvent[] = read.map(({ local, location, description }) => {
    const staged = scsExpressStage(description);
    return { local_time: local, ...(location ? { location } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
  });
  const latest = events[0]!;
  const staged = leadingScan(events, SCS_EXPRESS_MAP);
  const stage = staged?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
