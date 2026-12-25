import { carrierIdFromName } from '../../core/catalog/hints.js';
import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { PROGRESS } from '../../core/result/partial.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, canadaProvinceTimeZone, usStateTimeZone } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { accufrateStage, statusMap } from './status.js';

export const PROVIDER = 'accufrate';
export const ACCUFRATE_ORIGIN = 'https://app.accufrate.com';
/** The guest tracking page; it answers with a redirect to the same page with a token added. */
export const ACCUFRATE_TRACK_PATH = '/common/trackShipment.aspx';
export const ACCUFRATE_MAX_BYTES = 1_000_000;

// A BOL, PRO or white-glove number as the tracker takes it.
const NUMBER = /^[A-Z0-9]{4,30}$/;
// The tracker's whole answer for a number it holds no shipment under.
const NOT_FOUND = 'This tracking number cannot be found, please check the number and try again.';
// Bot checks a CDN or firewall could put in place of the page.
const CHALLENGE = /captcha|_cf_chl_opt|cf-turnstile|challenge-platform|<title>\s*Just a moment|Attention Required|AwsWafIntegration|awswaf\.com|_Incapsula_Resource|The requested URL was rejected|Access denied/i;
const GROUP_DATE = /^Date:\s*[A-Za-z]+,\s*(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const CLOCK = /^(\d{1,2}):(\d{2}) ([AP]M)$/i;
const DAY = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
// A terminal's town and two-letter state, as an activity names it.
const PLACE = /^[A-Z][A-Z .'-]{0,60}, [A-Z]{2}$/i;
// The activities that say where the freight is: at a terminal, or out for delivery from one.
const LOCATED = /^LTL - (?:At|Out for delivery in) (.+)$/i;
const POUNDS = /^([\d,]{1,9}(?:\.\d{1,3})?)\s*(lbs?|kgs?)$/i;
const POUNDS_TO_KG = 0.453_592_37;
const MAX_ROWS = 300;
const NO_ESTIMATE: ReadonlySet<string> = new Set(['delivered', 'returned']);

/**
 * The LTL carriers by the names the tracker gives them, letters and digits only, in lower case:
 * the names seen in its replies, and Con-way, whose PRO files accuFRATE kept under CONWAY before
 * the page named XPO.
 */
const OWN_NAMES: Readonly<Record<string, string>> = { xpologistics: 'xpo-ltl', conway: 'xpo-ltl', estes: 'estes', rl: 'rl-carriers' };
/** Other US LTL carriers with their own adapter, which a name the catalog gives one of them names. */
const LTL_CARRIERS: ReadonlySet<string> = new Set([
  'saia', 'old-dominion', 'abf-freight', 'aaa-cooper', 'averitt', 'central-transport', 'dayton-freight', 'fedex-freight',
  'pitt-ohio', 'southeastern-freight-lines', 'tforce-freight', 'ward-trucking', 'a-duie-pyle', 'oak-harbor',
  'daylight-transport', 'roadrunner', 'estes', 'xpo-ltl', 'rl-carriers',
]);

/** A number as the tracker takes it: letters and digits without spaces, dots or dashes. */
export function normalizeAccufrateNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Enter an accuFRATE BOL number or the LTL carrier\'s PRO number');
  return number;
}

/** The guest tracking address for a number. */
export function accufrateTrackUrl(number: string): string {
  return `${ACCUFRATE_ORIGIN}${ACCUFRATE_TRACK_PATH}?trackNo=${encodeURIComponent(number)}`;
}

/** A span's text, or undefined when the page has no such span. */
function span(html: string, id: string): string | undefined {
  const match = new RegExp(`<span\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</span>`).exec(html);
  return match ? textFromHtml(match[1], 200) : undefined;
}

/** The number the page's form posts back to, which the tracker takes from the address it answered. */
function echoedNumber(html: string): string | undefined {
  const action = /<form\b[^>]*\bid="frmTracking"[^>]*>/.exec(html)?.[0];
  const query = action && /\baction="[^"?]*\?([^"]*)"/.exec(action)?.[1];
  const number = query ? new URLSearchParams(query.replace(/&amp;/g, '&')).get('trackNo') : null;
  return number === null ? undefined : normalizeTrackingNumber(number);
}

/** A day the page writes M/D/YYYY, as an ISO date. */
function dayOf(value: string, month: string, date: string, year: string): string {
  const day = calendarDay(Number(year), Number(month), Number(date));
  if (!day) throw new SchemaError(PROVIDER, `accuFRATE returned an invalid date: ${value}`);
  return day;
}

/** A row's wall clock on its group's day; 12:00 AM is a day without a time. */
function wallClock(day: string, value: string): string {
  const match = CLOCK.exec(value);
  const hour = Number(match?.[1]);
  const minute = Number(match?.[2]);
  if (!match || hour < 1 || hour > 12 || minute > 59) throw new SchemaError(PROVIDER, 'accuFRATE returned an invalid clock');
  const pm = match[3]!.toUpperCase() === 'PM';
  if (!pm && hour === 12 && minute === 0) return day;
  const hours = (hour % 12) + (pm ? 12 : 0);
  return `${day}T${String(hours).padStart(2, '0')}:${match[2]}:00`;
}

const cellsOf = (row: string, tag: 'td' | 'th'): string[] =>
  [...row.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))].map((cell) => textFromHtml(cell[1], 300));

/**
 * The Travel History grid's rows, newest first as the page lists them: a header row for each
 * day, newest first, then that day's activities by their time, newest first.
 */
function travelHistory(html: string): CarrierEvent[] {
  const start = html.indexOf('id="rgTravelHistory_ctl00"');
  if (start < 0) throw new SchemaError(PROVIDER, 'accuFRATE returned a shipment without its Travel History');
  const end = html.indexOf('</table>', start);
  const table = html.slice(start, end < 0 ? undefined : end);
  const headers = cellsOf(/<thead\b[\s\S]*?<\/thead>/.exec(table)?.[0] ?? '', 'th');
  const timeColumn = headers.indexOf('Date & Time');
  const activityColumn = headers.indexOf('Activity');
  const locationColumn = headers.indexOf('Location');
  if (timeColumn < 0 || activityColumn < 0) throw new SchemaError(PROVIDER, 'accuFRATE changed its Travel History columns');
  const rows = [...table.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/g)];
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'accuFRATE returned too many Travel History rows');
  const events: CarrierEvent[] = [];
  let day: string | undefined;
  for (const [, attributes, inner] of rows) {
    const kind = /\bclass="([^"]*)"/.exec(attributes!)?.[1] ?? '';
    if (/\brgGroupHeader\b/.test(kind)) {
      const heading = cellsOf(inner!, 'td').find((cell) => cell.startsWith('Date:')) ?? '';
      const date = GROUP_DATE.exec(heading);
      if (!date) throw new SchemaError(PROVIDER, 'accuFRATE returned an invalid Travel History day');
      day = dayOf(heading, date[1]!, date[2]!, date[3]!);
      continue;
    }
    if (!/\brg(?:Alt)?Row\b/.test(kind)) continue;
    const cells = cellsOf(inner!, 'td');
    const description = cells[activityColumn] ?? '';
    if (!day || !description || cells.length !== headers.length) throw new SchemaError(PROVIDER, 'accuFRATE returned an invalid Travel History row');
    const local_time = wallClock(day, cells[timeColumn] ?? '');
    const named = LOCATED.exec(description)?.[1];
    const location = (locationColumn >= 0 ? cells[locationColumn] : '') || (named && PLACE.test(named) ? named : '');
    const stage = accufrateStage(description);
    events.push({ local_time, description, ...(location ? { location } : {}), ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) });
  }
  return datedAloneInPlace(events);
}

const dayAlone = (event: CarrierEvent): boolean => event.local_time?.length === 10;

/**
 * The page lists a step dated by its day alone, at 12:00 AM, below its day's timed rows, but it
 * could be any time that day: it goes above the newest of them at an earlier stage, as a
 * delivery dated by its day above that morning's run out for delivery.
 */
function datedAloneInPlace(events: CarrierEvent[]): CarrierEvent[] {
  const ordered = [...events];
  for (const step of events.filter(dayAlone)) {
    const rank = PROGRESS[step.stage as Stage];
    if (rank === undefined) continue;
    const earlier = ordered.find((other) => !dayAlone(other) && other.local_time!.startsWith(`${step.local_time}T`)
      && (PROGRESS[other.stage as Stage] ?? rank) < rank);
    if (!earlier || ordered.indexOf(earlier) > ordered.indexOf(step)) continue;
    ordered.splice(ordered.indexOf(step), 1);
    ordered.splice(ordered.indexOf(earlier), 0, step);
  }
  return ordered;
}

/** The total weight in kilograms, from the page's pounds. */
function weightOf(value: string | undefined): number | undefined {
  const match = POUNDS.exec(value ?? '');
  const amount = match ? Number(match[1]!.replace(/,/g, '')) : Number.NaN;
  if (!match || !Number.isFinite(amount) || amount <= 0) return undefined;
  const kg = match[2]!.toLowerCase().startsWith('lb') ? amount * POUNDS_TO_KG : amount;
  return Math.round(kg * 1000) / 1000;
}

/** The destination's country from its state or province, "ROSEBURG, OR. 97470". */
function countryOf(destination: string | undefined): string | undefined {
  const state = /,\s*([A-Za-z]{2})\.?(?:\s+[A-Za-z0-9 -]{3,10})?$/.exec(destination ?? '')?.[1];
  if (!state) return undefined;
  if (usStateTimeZone(state)) return 'US';
  return canadaProvinceTimeZone(state) ? 'CA' : undefined;
}

/** The LTL carrier the shipment moves with, by catalog id, and its PRO, when the page names a carrier the catalog tracks. */
function handoff(carrier: string | undefined, pro: string | undefined): { carrier: string; number: string } | undefined {
  const number = normalizeTrackingNumber(pro ?? '');
  if (!carrier || !NUMBER.test(number)) return undefined;
  const key = carrier.toLowerCase().replace(/[^a-z0-9]/g, '');
  const named = Object.hasOwn(OWN_NAMES, key) ? OWN_NAMES[key] : carrierIdFromName(carrier);
  return named && LTL_CARRIERS.has(named) ? { carrier: named, number } : undefined;
}

/**
 * The guest tracking page for `number`, its BOL, its PRO or its white-glove number. The page also
 * names the consignee and its town, state and ZIP.
 */
export function parseAccufratePage(html: string, number: string): CarrierResult {
  const echoed = echoedNumber(html);
  if (echoed !== undefined && echoed !== number) throw new IndeterminateError(PROVIDER, 'accuFRATE answered for another number');
  if (!html.includes('id="pnlTracking"')) {
    if (/<div\b[^>]*\bid="pnlError"/.test(html) && textFromHtml(html.slice(html.indexOf('id="pnlError"')), 2_000).includes(NOT_FOUND)) {
      throw new NotFoundError(PROVIDER);
    }
    if (CHALLENGE.test(html.slice(0, 100_000))) throw new ChallengeError(PROVIDER, 'accuFRATE answered with a browser check');
    throw new SchemaError(PROVIDER, 'accuFRATE returned a page without a shipment');
  }
  const bol = span(html, 'lblBolNumber');
  const pro = span(html, 'lblPRO');
  const whiteGlove = span(html, 'lblWGTrackingNo');
  if (bol === undefined && pro === undefined) throw new SchemaError(PROVIDER, 'accuFRATE returned a shipment without its numbers');
  // Estes PROs come back without the dash they are printed with; the input is normalized the same way.
  if (![bol, pro, whiteGlove].some((value) => value && normalizeTrackingNumber(value) === number)) {
    throw new IndeterminateError(PROVIDER, 'accuFRATE answered for another shipment');
  }
  const partner = handoff(span(html, 'lblCarrier'), pro);
  const events = travelHistory(html);
  const latest = events[0];
  if (!latest) {
    throw new NoHistoryError(PROVIDER, 'accuFRATE lists the shipment without a Travel History', {
      reason: 'listed', ...(partner ? { deliveryCarrier: partner.carrier, deliveryTrackingNumber: partner.number } : {}),
    });
  }
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const eta = DAY.exec(span(html, 'lblLTLETA') ?? '');
  const weight = weightOf(span(html, 'lblWeight'));
  const consignee = clean(span(html, 'lblConsignee'), 120);
  const destination = clean(span(html, 'lblDestination'), 120);
  const country = countryOf(destination);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source } : {}),
    last_status_text: latest.description ?? null,
    last_update_local: latest.local_time,
    ...(eta && !(stage && NO_ESTIMATE.has(stage)) ? { expected_delivery: dayOf(eta[0], eta[1]!, eta[2]!, eta[3]!) } : {}),
    ...(weight !== undefined ? { weight_kg: weight } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(/\p{L}{2}/u.test(consignee) ? { receiver_name: consignee } : {}),
    ...(country ? { receiver_address: destination } : {}),
    ...(partner ? { delivery_carrier: partner.carrier, delivery_tracking_number: partner.number } : {}),
    events,
  };
}
