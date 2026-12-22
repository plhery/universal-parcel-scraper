/**
 * Vnlin's tracking page. Its form posts the air waybill to `trackIndex.html`, which answers with the
 * same page and, for a waybill Vnlin holds, a results block: a summary table with the waybill, the
 * date and time of its last update, the destination country and a status code, then a table of
 * scans, each with its sequence number, day, remark, place and time on a wall clock. A waybill it
 * does not hold gets the page without a results block, as the form does before any search, so that
 * reply cannot prove a waybill absent.
 *
 * The summary also names the receiver, an agent number and a phone number. None of it is read.
 */
import { load, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type ClassifiedWording } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { vnlinCodeStage, vnlinStage } from './status.js';

export const PROVIDER = 'Vnlin';
export const VNLIN_MAX_BYTES = 512 * 1024;
// Waybills seen are CNB and eight digits. The form takes any text, so this keeps a margin.
const NUMBER = /^(?=.*\d)[A-Z0-9]{6,20}$/;
const MAX_SCANS = 200;
// Days as "Thursday,May 09,2024", times as "15:11:54".
const DAY = /^(?:[A-Za-z]+,\s*)?([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{1,2}),\s*(\d{4})$/;
const TIME = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
// The place the first scan names when the shipment's details arrive, a cut "Shipment Information".
const NO_PLACE = /^shipment\s*inf/i;
// Bot checks and block pages a CDN or firewall could put in place of the page.
const BLOCKED = /_cf_chl_opt|cf-turnstile|g-recaptcha|h-captcha|_Incapsula_Resource|AwsWafIntegration|awswaf\.com|<title>\s*(?:Just a moment|Attention Required|Access Denied|403 Forbidden)/i;

/** A Vnlin air waybill in upper case, without spaces or separators. */
export function normalizeVnlinNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} air waybills are six to twenty letters and digits`);
  return number;
}

function invalid(message: string): never {
  throw new SchemaError(PROVIDER, message);
}

/** A day as an ISO date, read from its month's first three letters, its day and its year. */
function dayOf(text: string): string {
  const parts = DAY.exec(text);
  const day = parts ? DateTime.fromFormat(`${parts[1]} ${parts[2]} ${parts[3]}`, 'LLL d yyyy', { locale: 'en-US' }) : null;
  if (!day?.isValid) invalid(`${PROVIDER} returned an unreadable date`);
  return day.toISODate();
}

/** A wall clock from a day and a time of day, or the day alone when the time is blank. */
function wallClock(day: string, time: string): string {
  const date = dayOf(day);
  if (!time) return date;
  const parts = TIME.exec(time);
  if (!parts || Number(parts[1]) > 23 || Number(parts[2]) > 59 || Number(parts[3] ?? 0) > 59) invalid(`${PROVIDER} returned an unreadable time`);
  return `${date}T${parts[1]}:${parts[2]}${parts[3] ? `:${parts[3]}` : ''}`;
}

/** The labelled cells of one row, by the label shown beside each value, for the labels asked. */
function cells($: CheerioAPI, row: AnyNode, wanted: ReadonlyMap<string, string>): Map<string, string> {
  const read = new Map<string, string>();
  $(row).children('td').each((_, cell) => {
    const label = clean($(cell).children('span.tbltdtxt').first().text(), 40).replace(/:$/, '').toLowerCase();
    const field = wanted.get(label);
    if (field && !read.has(field)) read.set(field, clean($(cell).children('p').first().text(), 200));
  });
  return read;
}

// The summary's cells that are read; the receiver's, the agent's and the phone's are not.
const SUMMARY = new Map([['airwaybill no', 'number'], ['date', 'day'], ['time', 'time'], ['desitination', 'destination'],
  ['destination', 'destination'], ['status', 'status']]);
const SCAN = new Map([['number', 'sequence'], ['data', 'day'], ['date', 'day'], ['remarks', 'remark'], ['location', 'place'], ['time', 'time']]);

/** The scans of the waybill's table, newest first. */
function scans($: CheerioAPI, table: AnyNode[]): CarrierEvent[] {
  const rows = $(table).children('tbody').children('tr').toArray();
  if (rows.length > MAX_SCANS) invalid(`${PROVIDER} returned too many scans`);
  const read = rows.map((row, index) => {
    const cell = cells($, row, SCAN);
    const remark = cell.get('remark') ?? '';
    const day = cell.get('day') ?? '';
    if (!remark || !day) invalid(`${PROVIDER} returned a scan without its remark or date`);
    const place = cell.get('place') ?? '';
    const staged = vnlinStage(remark);
    const event: CarrierEvent = {
      local_time: wallClock(day, cell.get('time') ?? ''),
      description: remark,
      ...(place && !NO_PLACE.test(place) ? { location: place } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    return { event, index, sequence: Number(cell.get('sequence')) };
  });
  // Newest first by the wall clock, then by Vnlin's sequence number, then as the page lists them.
  const at = (event: CarrierEvent) => Date.parse(`${event.local_time!.length === 10 ? `${event.local_time}T00:00` : event.local_time}Z`);
  return read.sort((a, b) => at(b.event) - at(a.event)
    || (Number.isFinite(a.sequence) && Number.isFinite(b.sequence) ? b.sequence - a.sequence : 0)
    || a.index - b.index).map(({ event }) => event);
}

/** The waybill's status and scans, read from the tracking page's results for the whole waybill. */
export function parseVnlin(body: string, raw: string): CarrierResult {
  const number = normalizeVnlinNumber(raw);
  const $ = load(body);
  const results = $('.tracking-results');
  if (!results.length) {
    if (BLOCKED.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
    if ($('form.tracking-form [name="documentCode"]').length) {
      throw new IndeterminateError(PROVIDER, `${PROVIDER} shows no waybill under the number`, { reason: 'portal_not_found' });
    }
    invalid(`${PROVIDER} returned a page without its tracking form`);
  }

  const summaries = results.find('table').toArray()
    .filter((table) => /^AirwayBill No/i.test(clean($(table).find('thead th').first().text(), 40)))
    .map((table) => cells($, $(table).children('tbody').children('tr').first().get(0)!, SUMMARY))
    .filter((summary) => summary.has('number'));
  if (!summaries.length) invalid(`${PROVIDER} returned results without a waybill`);
  const mine = summaries.filter((summary) => normalizeTrackingNumber(summary.get('number') ?? '') === number);
  if (!mine.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another waybill`);
  if (mine.length > 1) invalid(`${PROVIDER} returned the waybill twice`);
  const summary = mine[0]!;

  const table = results.find('table').toArray().filter((node) => $(node).attr('id') === `result${number}`);
  if (table.length > 1) invalid(`${PROVIDER} returned the waybill's scans twice`);
  const events = table.length ? scans($, table) : [];
  const code = summary.get('status') ?? '';
  if (!code && !events.length) throw new NoHistoryError(PROVIDER);

  // The status the summary names by its code, else the newest scan's.
  const newest = events[0];
  const coded = code ? vnlinCodeStage(code) : undefined;
  const staged: ClassifiedWording | null = coded ? { stage: coded, source: 'carrier_map' }
    : newest?.stage ? { stage: newest.stage, source: newest.stage_source ?? 'carrier_map' } as ClassifiedWording : null;
  const updated = newest?.local_time ?? (summary.get('day') ? wallClock(summary.get('day')!, summary.get('time') ?? '') : null);
  const destination = (summary.get('destination') ?? '').toUpperCase();
  return {
    status: staged ? languageStageStatus(staged.stage) : 'unknown',
    ...(staged ? { current_stage: staged.stage, current_stage_source: staged.source } : {}),
    last_status_text: newest?.description || code || null,
    last_update: null,
    ...(updated ? { last_update_local: updated } : {}),
    expected_delivery: null,
    ...(/^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
