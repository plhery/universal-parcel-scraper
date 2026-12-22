import { load, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { flykingStage, flykingStateStage, statusMap } from './status.js';

export const PROVIDER = 'flyking';
// The tracker's answer for one number is a few kilobytes; its whole page about ten.
export const FLYKING_MAX_BYTES = 256 * 1024;

// C'Note numbers are digits: eight on older notes, nine on current ones.
const NUMBER = /^\d{7,12}$/;
// Bot checks a CDN or firewall could put in place of the answer.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected)|g-recaptcha|AwsWafIntegration|awswaf\.com/i;
// The tracker's two answers without scans: a number it does not know, and a note it holds no scan for yet.
const NOT_FOUND = /^We could not find this number\b/;
const NO_UPDATES = /^This C'Note has no tracking updates yet\b/;
// A day's heading over its scans, as `10 Oct 2026`, and a scan's time to the minute.
const DAY = /^(\d{1,2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4})$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SCAN = /^Scanned at (.{1,80}?) · ([01]\d|2[0-3]):([0-5]\d)$/;
// A delivery names who took the parcel after its step; the tracker writes SIGN or STAMP when the receipt carries no name.
const RECEIVED_BY = / · received by (.+)$/;
const UNNAMED = /^(?:SIGN(?:ATURE)?|STAMP|SEAL|SIGN\s*(?:&|AND)\s*STAMP)$/i;
const MAX_EVENTS = 100;

/** A Flyking C'Note number: digits only, as the tracker takes them. */
export function normalizeFlykingNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, "Flyking C'Note numbers are seven to twelve digits");
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** One day's heading as a calendar day. */
function day(text: string): string {
  const match = DAY.exec(text);
  const value = match ? calendarDay(Number(match[3]), MONTHS.indexOf(match[2]!) + 1, Number(match[1])) : null;
  return value ?? invalid('Flyking returned an invalid day');
}

/** One scan of a day: its step, its place and its clock on India's wall clock. */
function scan($: CheerioAPI, row: AnyNode, date: string): CarrierEvent & { signed_by?: string } {
  const what = clean($(row).children('.what').text(), 160);
  const where = SCAN.exec(clean($(row).children('.scan').text(), 120));
  if (!what || !where) return invalid('Flyking returned an invalid scan');
  const receiver = RECEIVED_BY.exec(what);
  const description = receiver ? what.slice(0, receiver.index) : what;
  const signedBy = receiver && !UNNAMED.test(receiver[1]!.trim()) ? receiver[1]!.trim() : undefined;
  const staged = flykingStage(description);
  return {
    local_time: `${date}T${where[2]}:${where[3]}:00`, description, location: where[1]!.trim(),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    ...(signedBy ? { signed_by: signedBy } : {}),
  };
}

/**
 * Reads the answer `www.flyking.in/track/?cn=` gives for one number. A note's result prints its
 * number, Flyking's state for it and its scans, grouped under their day's heading, newest first;
 * each scan gives its step, the branch that scanned it and its time. A delivery's receiver goes to
 * `signed_by`, unless the tracker shows only that the receipt was signed or stamped.
 */
export function parseFlykingResult(html: string, raw: string): CarrierResult {
  const number = normalizeFlykingNumber(raw);
  const $ = load(html);
  const results = $('section.track-result');
  if (results.length !== 1) {
    if (!results.length && CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Flyking answered with a browser check');
    return invalid(results.length ? 'Flyking answered for several numbers' : 'Flyking returned a page without its tracking result');
  }
  const result = results.first();
  const shown = /^C'Note (\S+)$/.exec(clean(result.find('.head .cn').first().text(), 80));
  if (!shown) return invalid('Flyking returned a result without its number');
  if (shown[1] !== number) throw new IndeterminateError(PROVIDER, 'Flyking answered for another number');
  const badge = result.find('.head .badge-state').first();
  const state = /\bstate-([a-z]+)\b/.exec(badge.attr('class') ?? '')?.[1];
  if (!state) return invalid('Flyking returned a result without its state');
  const message = clean(result.children('p').first().text(), 200);
  if (state === 'invalid') throw new InvalidInputError(PROVIDER, "Flyking does not take this as a C'Note number");
  if (state === 'notfound') {
    if (NOT_FOUND.test(message)) throw new NotFoundError(PROVIDER);
    if (NO_UPDATES.test(message)) throw new NoHistoryError(PROVIDER, 'Flyking holds no scan for the note yet', { reason: 'listed' });
    return invalid('Flyking returned an unknown answer without scans');
  }

  const events: (CarrierEvent & { signed_by?: string })[] = [];
  let date: string | null = null;
  for (const element of result.find('.events').children().toArray()) {
    if ($(element).is('h3.day')) date = day(clean($(element).text(), 40));
    else if ($(element).is('ol.timeline')) {
      if (!date) return invalid('Flyking returned scans without their day');
      for (const row of $(element).children('li').toArray()) events.push(scan($, row, date));
    }
  }
  if (!events.length) return invalid('Flyking returned a state without scans');
  if (events.length > MAX_EVENTS * 3) return invalid('Flyking returned too many scans');
  // Newest first, as the tracker lists them; a stable sort keeps the order of scans of one minute.
  events.sort((left, right) => (left.local_time! < right.local_time! ? 1 : left.local_time! > right.local_time! ? -1 : 0));

  const signedBy = events.find((event) => event.signed_by)?.signed_by;
  const kept: CarrierEvent[] = events.slice(0, MAX_EVENTS).map((event) => { const scan = { ...event }; delete scan.signed_by; return scan; });
  // Flyking's own state for the note stands when the newest scan has no stage.
  const fallback = flykingStateStage(state);
  const lead = kept[0]!.stage || !fallback ? leadingScan(kept, statusMap) : undefined;
  const stage = (lead?.stage ?? fallback) as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: kept[0]!.description!,
    last_update: null,
    last_update_local: kept[0]!.local_time!,
    expected_delivery: null,
    ...(stage === 'delivered' && signedBy ? { signed_by: signedBy } : {}),
    events: kept,
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
