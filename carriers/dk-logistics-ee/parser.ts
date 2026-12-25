/**
 * DK Logistics' tracker. Its tracking form posts the waybill to `/lib/track/hawb_post.php`, which redirects
 * to `www.dkl.ee/{lang}/hawb/{number}`, a page the server renders with the number back in the form. A
 * waybill it holds adds two blocks: the shipment's summary (`track_data`, lines of `label = value`: the
 * reference, the document number, the pickup date, origin and destination, contents, pieces, weight, the
 * current status, the delivery date and who signed) and its scans (`track_history`, one `hawb_history` block
 * per scan, each a list of labelled values: the date, the wording, comments and the place, and for the
 * delivery the signer). A waybill it does not hold gets the form alone.
 *
 * The page says its times are local to the place of each scan and names no zone, so they stay wall clocks.
 * DK Logistics' own scans carry a date without a time of day.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/text.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'DK Logistics';
// A page is about ten kilobytes.
export const DKL_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// Waybills are EE and nine digits; the form takes other references too, so 5 to 40 letters, digits and
// hyphens with a digit, starting and ending with a letter or digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9](?:[A-Z0-9-]{3,38})[A-Z0-9]$/;
// "2018-04-10 17:08:00", seconds optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/;
// "10 April 2018".
const DAY = /^(\d{1,2}) ([A-Za-z]+) (\d{4})$/;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|challenge-platform\/h\/[a-z]\/orchestrate/i;
const FORM = /action="\/lib\/track\/hawb_post\.php"/;
const ECHO = /<input\b[^>]*\bid="hawb_text"[^>]*>/;
const PAIR = /<h2 class="label">([^<]{1,80})<\/h2>\s*<span class="label">([\s\S]{0,1000}?)<\/span>/g;

// DK Logistics' own wording, as statuses.json records it.
const WORDED: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** DK Logistics' scans carry no codes: the map stages its own wording, the shared rules the rest. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => WORDED.get(normalizeStatusWording(wording)), gaps: [] };

/** Whether a page is Cloudflare's browser check rather than the tracker's. */
export const isDklChallenge = (body: string): boolean => CHALLENGE.test(body);

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A DK Logistics waybill, upper case and without spaces, as the tracker's address takes it. */
export function normalizeDklNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A scan's wall clock: a date and time, or a date alone, checked as a real day; null for the tracker's empty 0000-00-00. */
function readClock(value: string): string | null {
  if (/^0000-00-00/.test(value)) return null;
  const clock = CLOCK.exec(value);
  const day = clock ? null : DAY.exec(value);
  const month = clock ? Number(clock[2]) : day ? MONTHS.indexOf(day[2]!.toLowerCase()) + 1 : 0;
  const year = Number(clock?.[1] ?? day?.[3]);
  const date = Number(clock?.[3] ?? day?.[1]);
  if (!month) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan date`);
  const check = new Date(Date.UTC(year, month - 1, date));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== date) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan date`);
  const ymd = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
  if (!clock) return ymd;
  if (Number(clock[4]) > 23 || Number(clock[5]) > 59 || Number(clock[6] ?? 0) > 59) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  return `${ymd}T${clock[4]}:${clock[5]}:${clock[6] ?? '00'}`;
}

/** The summary's `label = value` lines, before the QR code's note. */
function summaryOf(section: string): Map<string, string> {
  const lines = new Map<string, string>();
  const text = section.replace(/<h2 class="title">[\s\S]*?<\/h2>/, '').split(/<h2 class='label'>|<div id="qrcodemessage">/)[0]!;
  for (const line of text.split(/<br\s*\/?>/i)) {
    const match = /^([^=]{1,60}?)\s*=\s*(.*)$/s.exec(textFromHtml(line, 300));
    if (!match) continue;
    // `Country` stands twice, under the origin's city and under the destination's.
    const label = match[1] === 'Country' && lines.has('Destination city') ? 'Destination country' : match[1]!;
    if (!lines.has(label)) lines.set(label, match[2]!);
  }
  return lines;
}

/** One scan's labelled values, with the label's colon dropped. */
function scanFields(block: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const [, label, value] of block.matchAll(PAIR)) {
    fields.set(textFromHtml(label, 80).replace(/\s*:$/, ''), textFromHtml(value, 300));
  }
  return fields;
}

/** The page for one waybill: its scans newest first, staged by DK Logistics' wording and the shared rules, and the summary's status. */
export function parseDklPage(body: string, raw: string): CarrierResult {
  const number = normalizeDklNumber(raw);
  if (isDklChallenge(body)) throw new ChallengeError(PROVIDER);
  const echo = ECHO.exec(body)?.[0];
  if (!FORM.test(body) || !echo) throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its tracking form`);
  // The form shows the number the page was asked for; another number is another lookup.
  if (squeeze(textFromHtml(/\bvalue="([^"]*)"/.exec(echo)?.[1] ?? '', 80)) !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  const dataAt = body.indexOf('<div class="track_data">');
  const historyAt = body.indexOf('<div class="track_history">');
  if (dataAt < 0 && historyAt < 0) throw new NotFoundError(PROVIDER);
  if (dataAt < 0 || (historyAt >= 0 && historyAt < dataAt)) throw new SchemaError(PROVIDER, `${PROVIDER} returned scans without a summary`);

  const summary = summaryOf(body.slice(dataAt, historyAt < 0 ? undefined : historyAt));
  // The waybill is the document number; an older layout gave a partner's waybill there and DK Logistics' as the reference.
  const owned = ['Document Nr.', 'Reference'].some((label) => squeeze(summary.get(label) ?? '') === number);
  if (!owned) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);

  const historyEnd = historyAt < 0 ? -1 : body.indexOf('<div class="clear"></div>', historyAt);
  const history = historyAt < 0 ? '' : body.slice(historyAt, historyEnd < 0 ? undefined : historyEnd);
  const blocks = history.split('<div class="hawb_history">').slice(1);
  if (blocks.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many scans`);
  const seen = new Set<string>();
  let taker = summary.get('Delivered to') ?? '';
  const events: CarrierEvent[] = [];
  // The page lists the oldest first; reversed, the sort below keeps the later of two scans at one time first.
  for (const block of blocks.reverse()) {
    const fields = scanFields(block);
    const description = fields.get('Tracking description') ?? '';
    if (!description) continue;
    const clock = readClock(fields.get('Action date') ?? '');
    if (!clock) continue;
    // A delivery names its signer, and the page repeats the signer as the scan's place, which is none.
    const signed = fields.has('Delivered');
    taker ||= fields.get('Delivered') ?? '';
    const location = signed ? '' : fields.get('Location') ?? '';
    const key = JSON.stringify([clock, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const own = WORDED.get(normalizeStatusWording(description));
    const worded = classifyWording(description, 'in_transit');
    const staged = own ? { stage: own, source: 'carrier_map' } : worded.source !== 'none' ? worded
      : signed ? { stage: 'delivered' as Stage, source: 'carrier_map' } : null;
    events.push({ local_time: clock, description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  // The summary's status settles a delivery the scans may not show yet; other statuses leave it to the scans.
  const status = summary.get('Current status') ?? '';
  const worded = status ? classifyWording(status, 'in_transit') : null;
  const parcel = worded && worded.source !== 'none' && worded.stage === 'delivered' ? worded : null;
  const stage = (parcel?.stage ?? lead?.stage) as Stage | undefined;
  const destination = countryCode(summary.get('Destination country') ?? '');
  // A waybill without its weight shows 0.0.
  const weight = /^\d{1,5}(?:\.\d{1,3})?$/.exec(summary.get('Weight (kg)') ?? '')?.[0];
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: parcel?.source ?? lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(stage === 'delivered' && /\p{L}/u.test(taker) ? { signed_by: taker.slice(0, 120) } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(Number(weight) > 0 ? { weight_kg: Number(weight) } : {}),
    events,
  };
}
