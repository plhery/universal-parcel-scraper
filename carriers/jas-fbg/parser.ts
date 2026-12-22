/**
 * JAS-FBG's tracker. `parcel.jasfbg.com.pl/pubtracing.aspx` is an ASP.NET form: the page posts its own state back with
 * the number in `ctl00$searchPlaceHolder$tbWayBillNo` and the search button, and answers with the same page: the
 * number echoed in the box, the current status (`lbCurrentStatus`) with its date (`lbCurrentDate`), and a history
 * table of a date (`rlbStatusDate`) and a status (`rlbStatus`) per row. A number it does not hold shows an empty
 * status and one history row without a status, dated with the server's clock, as the page shows before a search.
 *
 * Dates read "2026-03-02 09:14:05", without an offset, so they are kept as wall clocks.
 */
import { load, type CheerioAPI } from '../../core/transport/html.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { statusMap } from './status.js';

export const PROVIDER = 'JAS-FBG';
export const JAS_FBG_TRACKER = 'https://parcel.jasfbg.com.pl/pubtracing.aspx';
export const JAS_FBG_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// Its help pages give waybill numbers as ten digits; the box takes any text: 6 to 30 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/;
const BOX = 'ctl00$searchPlaceHolder$tbWayBillNo';
const BUTTON = 'ctl00$searchPlaceHolder$btSearch';
const PANEL = '#ctl00_contentPlaceHolder_isData';
const BLOCKED = /<title>\s*(?:Access Denied|Just a moment|Attention Required|Request Rejected)|cf-chl-|cf-turnstile|g-recaptcha/i;

/** A JAS-FBG number, upper case and without spaces. */
export function normalizeJasFbgNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 30 letters and digits`);
  return number;
}

/** The tracking page, or the error for a page that is not it. */
function trackingPage(html: string): CheerioAPI {
  if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} returned a verification page`);
  const $ = load(html);
  const form = $('form#aspnetForm');
  if (form.length !== 1 || form.find(`input[name="${BOX}"]`).length !== 1) {
    throw new TransportError(PROVIDER, `${PROVIDER} answered with another page`);
  }
  return $;
}

/** The form's fresh state with the number and the search button, as the page posts it. */
export function jasFbgFormFields(html: string, raw: string): URLSearchParams {
  const number = normalizeJasFbgNumber(raw);
  const $ = trackingPage(html);
  const form = $('form#aspnetForm');
  const button = form.find(`input[type="submit"][name="${BUTTON}"]`).attr('value');
  if (form.attr('method')?.toLowerCase() !== 'post' || !/^(?:\.\/)?pubtracing\.aspx$/i.test(form.attr('action') ?? '') || !button
    || button.length > 80) {
    throw new SchemaError(PROVIDER, `${PROVIDER} tracking form changed`);
  }
  const fields = new URLSearchParams();
  for (const input of form.find('input[type="hidden"][name]').toArray()) {
    const name = $(input).attr('name')!;
    const value = $(input).attr('value') ?? '';
    if (name.length > 80 || value.length > 100_000) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid form state`);
    fields.set(name, value);
  }
  if (!fields.get('__VIEWSTATE')) throw new SchemaError(PROVIDER, `${PROVIDER} returned no form state`);
  fields.set(BOX, number);
  fields.set(BUTTON, button);
  return fields;
}

/** A wall clock, checked as a real date and time. */
function readClock(value: string): string | null {
  const match = CLOCK.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** The answer for one number: its statuses newest first, staged by their wording. */
export function parseJasFbg(html: string, raw: string): CarrierResult {
  const number = normalizeJasFbgNumber(raw);
  const $ = trackingPage(html);
  const panel = $(PANEL);
  const current = panel.find('#ctl00_contentPlaceHolder_lbCurrentStatus');
  const currentDate = panel.find('#ctl00_contentPlaceHolder_lbCurrentDate');
  if (panel.length !== 1 || current.length !== 1 || currentDate.length !== 1) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its status`);
  }
  if (($(`input[name="${BOX}"]`).attr('value') ?? '').trim() !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  const rows = panel.find('tr').toArray().filter((row) => $(row).find('span[id$="_rlbStatusDate"]').length > 0);
  if (rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many statuses`);
  const scans = rows.map((row) => ({
    date: clean($(row).find('span[id$="_rlbStatusDate"]').first().text(), 40),
    description: clean($(row).find('span[id$="_rlbStatus"]').first().text(), 300),
  })).filter((scan) => scan.description);
  const status = clean(current.text(), 300);
  // An empty status and history without one is the page before a search: the tracker holds nothing for the number.
  if (!scans.length && !status) throw new NotFoundError(PROVIDER);
  if (!scans.length) scans.push({ date: clean(currentDate.text(), 40), description: status });
  // The table's order is not stated: put it newest first before sorting, so a tie keeps the newer status first.
  if (scans.length > 1 && scans[0]!.date < scans[scans.length - 1]!.date) scans.reverse();

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    const local = readClock(scan.date);
    if (!local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status date`);
    const key = JSON.stringify([local, scan.description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(scan.description, 'in_transit');
    events.push({ local_time: local, description: scan.description,
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source! } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
