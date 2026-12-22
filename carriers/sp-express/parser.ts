import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { spExpressStage } from './status.js';

export const PROVIDER = 'SP Express';
// A parcel's page is about 45 kB, most of it the site's own markup.
export const SP_EXPRESS_MAX_BYTES = 1024 * 1024;
export const SP_EXPRESS_HOST = 'https://en.sp.express';
// Its own order numbers: 483, the sending date as YYMMDD and six digits.
const ORDER = /^483\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{6}$/;
// Parcels of Cainiao's economy flow, on the tracker's Cainiao page: a destination country code and twelve digits.
const CAINIAO = /^[A-Z]{2}\d{12}$/;
// A firewall or bot check's page, which can come back with HTTP 200.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access Denied)|_cf_chl_opt|cf-turnstile|captcha-delivery\.com/i;
// The notice the search page shows after the tracker sent an unknown number back to it, in English and Polish.
const NOT_FOUND = /\$\.notify\(\s*"(?:Shipping not find the specified ID!|Nie znaleziono przesyłki o podanym ID!)/;
// The notice in place of the history of an older parcel.
const ARCHIVED = /^(?:Status history is in archive|Historia statusów tej przesyłki już wygasła)\.?$/i;
// "2026-03-02T14:05:09" in a time element, "2026-03-02 14:05" or "02.03.2026, 14:05" in a cell's text.
const CLOCK = /^(?:(\d{4})-(\d{2})-(\d{2})[ T]|(\d{2})\.(\d{2})\.(\d{4}),? )(\d{2}:\d{2})(?::(\d{2}))?$/;
const WEIGHT = /^(\d{1,5}(?:[.,]\d{1,3})?)\s*(kg|g)$/i;
const DIMENSIONS = /^\d{1,4}(?:[.,]\d{1,2})?(?: × \d{1,4}(?:[.,]\d{1,2})?){2} cm$/;
// A partner's or Cainiao's reference the tracker puts in brackets after a wording, as "(SINT0000000001)".
const REFERENCE = /^[A-Z]{0,8}\d{5,}[A-Z]{0,4}$/i;
// Who took the parcel, which partners put where the place goes: "Signed by: …", "Odebrał: …".
const PERSON = /:|\b(?:sign|podpis|odebra|odbior|receiv|recipient|empf)/i;
const SIGNED = /\b(?:sign|podpis|odebra|odbior|receiv|recipient|empf)[\p{L}]*(?:\s+(?:by|przez|von))?\s*:\s*(.+)$/iu;
// The receiver's postcode in brackets after the country: "France (71580)".
const POSTCODE = /\(([^()]{1,16})\)\s*$/;
const MAX_ROWS = 300;
// The progress rail's steps by the name of their picture, and the stage each one reaches.
const RAIL: ReadonlyMap<string, Stage> = new Map([
  ['new', 'registered'],
  ['accepted', 'accepted'],
  ['hub', 'in_transit'],
  ['transportation', 'in_transit'],
  ['delivery', 'out_for_delivery'],
  ['delivered', 'delivered'],
]);
const RAIL_PICTURE = /\/ico_([a-z]+?)(?:_on)?\.png$/;

/** Which of the tracker's pages looks a number up. */
export type SpExpressPage = 'tt' | 'tt-cainiao';

/** An SP Express order number, or a Cainiao parcel's, in capitals; anything else is not one it issues. */
export function normalizeSpExpressNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!ORDER.test(number) && !CAINIAO.test(number)) {
    throw new InvalidInputError(PROVIDER, 'SP Express numbers are 483, a sending date and six digits, or a country code and twelve digits');
  }
  return number;
}

/** The tracker page that looks the number up: Cainiao parcels have their own. */
export function spExpressPage(raw: string): SpExpressPage {
  return CAINIAO.test(normalizeSpExpressNumber(raw)) ? 'tt-cainiao' : 'tt';
}

/** The tracker's page for one number. */
export function spExpressTrackingUrl(raw: string): string {
  const number = normalizeSpExpressNumber(raw);
  return `${SP_EXPRESS_HOST}/${spExpressPage(number)}/${number}`;
}

/** The search page an unknown number is sent back to. */
export function spExpressSearchUrl(raw: string): string {
  return `${SP_EXPRESS_HOST}/${spExpressPage(raw)}`;
}

/** A scan's wall clock. The page names no zone, and partners scan in other countries, so it stays local. */
function wallClock(cell: Cheerio<AnyNode>): string {
  const match = CLOCK.exec(clean(cell.find('time[datetime]').attr('datetime') ?? cell.text(), 40));
  const local = match ? `${match[1] ?? match[6]}-${match[2] ?? match[5]}-${match[3] ?? match[4]}T${match[7]}:${match[8] ?? '00'}` : '';
  // Parsing in UTC checks the calendar digits only; the wall clock keeps no offset.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'SP Express returned an invalid scan time');
  }
  // The hub's manifest and inbound scans come dated at midnight: a day without a time.
  return local.endsWith('T00:00:00') ? local.slice(0, 10) : local;
}

/** A place as the tracker writes it ("Nysa", "Unna (DE)", "Paris/France"), or nothing for a person, a reference or a dash. */
function place(text: string): string {
  const value = clean(text, 120).replace(/\s*\/\s*/g, ', ').replace(/^[\s,]+|[\s,]+$/g, '');
  if (!/\p{L}/u.test(value) || PERSON.test(value) || REFERENCE.test(value)) return '';
  return value;
}

/** Who took the parcel, where a partner puts them in the place ("Signed By: …"), or an empty string. */
function signer(text: string): string {
  const name = clean(SIGNED.exec(clean(text, 160))?.[1] ?? '', 100).replace(/[\s.,;:-]+$/, '');
  return /\p{L}/u.test(name) ? name : '';
}

/**
 * A wording and what the tracker puts in brackets after it: the place of the
 * scan, a reference or who signed. A place and who signed are kept.
 */
function split(text: string): { wording: string; place: string; signer: string } {
  const value = clean(text, 400);
  if (!value.endsWith(')')) return { wording: value, place: '', signer: '' };
  let depth = 0;
  for (let index = value.length - 1; index >= 0; index -= 1) {
    if (value[index] === ')') depth += 1;
    else if (value[index] === '(' && --depth === 0) {
      const wording = clean(value.slice(0, index), 300);
      // A wording that is all brackets is kept whole.
      if (!wording) break;
      const inner = value.slice(index + 1, -1);
      return { wording, place: place(inner), signer: signer(inner) };
    }
  }
  return { wording: value, place: '', signer: '' };
}

/** A scan and who signed for it, where the partner names them. */
interface Scan { event: CarrierEvent; signer: string }

/**
 * The history table's rows, newest first: the clock, the wording and, with a third column, the
 * place. The columns count by their order, since only their headings are translated.
 */
function scans(table: Cheerio<AnyNode>, $: CheerioAPI): Scan[] {
  if (table.length > 1) throw new SchemaError(PROVIDER, 'SP Express returned several histories');
  const rows = table.find('tbody tr').toArray();
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'SP Express returned an oversized history');
  const seen = new Set<string>();
  const events: Scan[] = [];
  for (const row of rows) {
    const cells = $(row).children('td');
    if (cells.length !== 2 && cells.length !== 3) throw new SchemaError(PROVIDER, 'SP Express returned an invalid scan');
    const local = wallClock(cells.eq(0));
    const { wording, place: bracketed, signer: named } = split(cells.eq(1).text());
    if (!wording) throw new SchemaError(PROVIDER, 'SP Express returned a scan without wording');
    const beside = cells.eq(2).text();
    const location = place(beside) || bracketed;
    const key = JSON.stringify([local, wording.toLowerCase(), location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = spExpressStage(wording);
    events.push({ event: { local_time: local, description: wording, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) },
    signer: signer(beside) || named });
  }
  return events;
}

/** The furthest lit step of the progress rail. */
function railStage($: CheerioAPI): Stage | undefined {
  const picture = $('.spx-tracking-progress__step.is-active img').last().attr('src');
  return RAIL.get(RAIL_PICTURE.exec(picture ?? '')?.[1] ?? '');
}

/** The order details, by their labels in lower case. */
function details($: CheerioAPI): Map<string, string> {
  const values = new Map<string, string>();
  $('.spx-tracking-details__item').each((_, item) => {
    const label = clean($(item).children('dt').text(), 60).toLowerCase();
    if (label && !values.has(label)) values.set(label, clean($(item).children('dd').text(), 120));
  });
  return values;
}

function weight(text: string | undefined): number | undefined {
  const match = WEIGHT.exec(text ?? '');
  if (!match) return undefined;
  const value = Number(match[1]!.replace(',', '.')) / (match[2]!.toLowerCase() === 'g' ? 1000 : 1);
  return value > 0 ? Math.round(value * 1000) / 1000 : undefined;
}

/** The number the page's Reference link opens, on the page it was asked on. */
function referenced($: CheerioAPI, page: SpExpressPage): string {
  const link = $('a.spx-tracking-share__link');
  if (link.length !== 1) return '';
  let url: URL;
  try { url = new URL(clean(link.attr('href'), 300), SP_EXPRESS_HOST); } catch { return ''; }
  const match = /^\/(tt|tt-cainiao)\/([^/]+)\/?$/.exec(url.pathname);
  if (!match || match[1] !== page) return '';
  try { return decodeURIComponent(match[2]!).toUpperCase(); } catch { return ''; }
}

/**
 * The tracker's search page an unknown number was sent back to. The session
 * holds the notice it shows; any other page is not an answer about the number.
 */
export function parseSpExpressSearchPage(html: string): never {
  if (NOT_FOUND.test(html)) throw new NotFoundError(PROVIDER);
  if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'SP Express answered with a browser check');
  throw new IndeterminateError(PROVIDER, 'SP Express sent the lookup back to its search page without a notice');
}

/**
 * SP Express's tracker page for one number, `/tt/{number}` or
 * `/tt-cainiao/{number}`: the progress rail, the current status, the history
 * newest first, or a notice that it is archived, the order details and a
 * Reference link that opens the number. The link must open the number asked.
 */
export function parseSpExpress(html: string, raw: string): CarrierResult {
  const number = normalizeSpExpressNumber(raw);
  const $ = load(html);
  if (!$('form#tt-form').length) {
    if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'SP Express answered with a browser check');
    throw new SchemaError(PROVIDER, 'SP Express did not return its tracking page');
  }
  const status = $('.spx-tracking-current-status__title');
  if (!status.length) {
    if (NOT_FOUND.test(html)) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, 'SP Express returned a page without a shipment');
  }
  if (status.length > 1) throw new SchemaError(PROVIDER, 'SP Express returned several shipments');
  const echoed = referenced($, spExpressPage(number));
  if (!echoed) throw new SchemaError(PROVIDER, 'SP Express returned a shipment without its number');
  if (echoed !== number) throw new IndeterminateError(PROVIDER, 'SP Express answered for another number');

  const table = $('table.spx-tracking-table');
  const rows = scans(table, $);
  const events = rows.map((row) => row.event);
  const archived = $('.spx-tracking-notice--warning').toArray().some((element) => ARCHIVED.test(clean($(element).text(), 80)));
  if (!table.length && !archived) throw new SchemaError(PROVIDER, 'SP Express returned a shipment without its history');
  // The clock under the status is the one of the order's first step, whatever came after it, so it
  // does not date the status.
  const { wording: current, signer: statusSigner } = split(status.text());
  if (!events.length && !current) throw new NoHistoryError(PROVIDER);

  const values = details($);
  const kilograms = weight(values.get('package weight') ?? values.get('weight'));
  const dimensions = values.get('parcel dimensions') ?? '';
  // "France (71580)": the country, and the receiver's postcode in brackets.
  const receiver = values.get('receiver country') ?? '';
  const country = countryCode(clean(receiver.replace(/\s*\([^()]*\)\s*$/, ''), 60));
  const postcode = clean(POSTCODE.exec(receiver)?.[1] ?? '', 16);
  const facts = {
    expected_delivery: null,
    ...(kilograms ? { weight_kg: kilograms } : {}),
    ...(DIMENSIONS.test(dimensions) ? { dimensions_text: dimensions } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(/\d/.test(postcode) ? { receiver_address: postcode } : {}),
  };

  if (!events.length) {
    // An older parcel's history is archived: its status is all that is left, without its clock.
    const worded = spExpressStage(current);
    const stage = worded?.stage ?? railStage($);
    return {
      status: stage ? languageStageStatus(stage) : 'unknown',
      ...(stage ? { current_stage: stage, current_stage_source: worded?.source ?? 'carrier_map' } : {}),
      last_status_text: current,
      last_update: null,
      ...facts,
      ...(stage === 'delivered' && statusSigner ? { signed_by: statusSigner } : {}),
      summary_only: true,
      events: [],
    };
  }

  // Clocks come from several countries and keep no zone, so the page's order stands.
  const newest = events[0]!;
  const scanned = events.find((event) => event.stage);
  const stage = scanned?.stage as Stage | undefined ?? railStage($);
  const delivered = stage === 'delivered' ? rows.find((row) => row.event.stage === 'delivered') : undefined;
  const signedBy = stage === 'delivered' ? delivered?.signer || statusSigner : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: scanned?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time,
    ...facts,
    ...(signedBy ? { signed_by: signedBy } : {}),
    events,
  };
}
