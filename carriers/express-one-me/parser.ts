/**
 * Express One Montenegro's tracker, which AntSoft built as it built City Express's in Serbia. Its
 * tracking page opens an anonymous session and puts its CSRF token in a `meta` tag; its form asks,
 * through htmx, for the fragment `/htmx-fragment/shipment-trace-by-number-result` with a centre and
 * eight digits. The fragment is City Express's: the shipment's status, a list of its details with
 * its number, then the scans of each parcel under its number, newest first, each a clock, the depot
 * and the wording. A number the tracker does not know gets a notice that no shipment has that
 * number or a status yet.
 *
 * The scans' clocks have no zone, so they stay wall clocks.
 */
import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { Element } from 'domhandler';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { paddedDate } from '../../core/time/fields.js';
import { clean } from '../../core/transport/text.js';

export const PROVIDER = 'Express One Montenegro';
// The tracking page is about 16 kB and a long history a few kilobytes.
export const EXPRESS_ONE_ME_MAX_BYTES = 512 * 1024;
/** The address of the fragment the tracking form asks for. */
export const EXPRESS_ONE_ME_FRAGMENT = '/htmx-fragment/shipment-trace-by-number-result';

// A centre the tracker offers, the shipment's eight digits and, for one parcel of it, two more.
const NUMBER = /^(49900[15])(\d{8})(\d{2})?$/;
// Spring Security's CSRF token and the header the page's script sends it in.
const TOKEN = /^[A-Za-z0-9_-]{16,200}$/;
const HEADER = /^X-[A-Za-z-]{1,40}$/;
const BLOCK = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected)|_cf_chl_opt|cf-turnstile|captcha/i;
// The tracker's answer for a number it does not know, in its Montenegrin and in English.
const NOT_FOUND = /^(?:Pošiljka sa ovim brojem ne postoji ili još uv(?:ij)?ek nema status|The shipment with this number does not exist or does not have a status yet)\.?$/i;
const SHIPMENT_LABEL = /^(?:Broj pošiljke|Shipment Nr)$/i;
const DESTINATION_LABEL = /^(?:Odredište|Destination)$/i;
const WEIGHT_LABEL = /^Težina$/i;
// "1,00 kg"
const KILOGRAMS = /^(\d{1,5})(?:,(\d{1,3}))? ?kg$/i;
// "Paket br. 499 001 00000001 16" above a parcel's scans.
const PARCEL = /^(?:Paket br\.|Parcel nr\.)\s*([\d ]{14,24})$/i;
const PRINTED = /^\d{14}(?:\d{2})?$/;
// "04.04.2026 10:21"
const CLOCK = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})$/;
// A delivery, a return or a problem, which the status above the scans can decide before they show it.
const ENDED: ReadonlySet<string> = new Set<Stage>(['delivered', 'returned', 'exception']);
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/**
 * City Express's wordings, in Serbian and English, with the Montenegrin spelling, which carry no
 * code. Another wording falls to the shared wording rules.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map([
  ['preuzimanje u toku', 'registered'],
  ['pickup in progress', 'registered'],
  ['pošiljka uneta u sistem', 'accepted'],
  ['pošiljka unijeta u sistem', 'accepted'],
  ['initialization', 'accepted'],
  ['utovareno za isporuku', 'out_for_delivery'],
  ['utovareno za dostavu', 'out_for_delivery'],
  ['loaded for delivery', 'out_for_delivery'],
  ['na isporuci', 'out_for_delivery'],
  ['isporučeno na paketomat', 'ready_for_pickup'],
  ['deposit in parcel terminal', 'ready_for_pickup'],
  ['isporučeno', 'delivered'],
  ['delivered', 'delivered'],
]);

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => WORDINGS.get(wording), gaps: [] };

/** A scan's or status's stage: the map, else the shared wording rules, else nothing. */
function stageOf(wording: string): ClassifiedWording | null {
  const mapped = WORDINGS.get(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** An Express One Montenegro number split into the tracker's two fields. */
export interface ExpressOneMeNumber {
  /** The whole number asked: a shipment's fourteen digits or a parcel's sixteen. */
  number: string;
  /** The centre code, the tracker's first field. */
  centre: string;
  /** The eight digits of its second field. */
  serial: string;
  /** The shipment's fourteen digits. */
  shipment: string;
}

/**
 * A shipment number is a centre code the tracker offers, 499 001 or 499 005, and eight digits; a
 * parcel of it adds two, as the tracker's notice describes them.
 */
export function expressOneMeNumber(raw: string): ExpressOneMeNumber {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  const match = NUMBER.exec(number);
  if (!match) {
    throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are a centre code 499 001 or 499 005 and eight digits, with two more for a parcel`);
  }
  return { number, centre: match[1]!, serial: match[2]!, shipment: `${match[1]}${match[2]}` };
}

/** A firewall or bot-check page in place of the site's own. */
export function isBlockPage(html: string): boolean {
  return BLOCK.test(html.slice(0, 64_000));
}

/**
 * The CSRF token of the tracking page and the header its script sends it in. The page's form must
 * still offer the centre asked for.
 */
export function parseExpressOneMePage(html: string, centre: string): { header: string; token: string } {
  if (isBlockPage(html)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const $ = load(html);
  const tokens = $('meta[name="_csrf"]');
  const headers = $('meta[name="_csrf_header"]');
  const token = tokens.length === 1 ? tokens.attr('content') ?? '' : '';
  const header = headers.length === 1 ? headers.attr('content') ?? '' : '';
  const forms = $('form').filter((_, form) => $(form).attr('hx-get') === EXPRESS_ONE_ME_FRAGMENT);
  if (!TOKEN.test(token) || !HEADER.test(header) || forms.length !== 1
    || forms.find('input[name="track-trace-page-shipment-number"]').length !== 1) {
    throw new SchemaError(PROVIDER, `${PROVIDER} tracking page changed`);
  }
  const centres = forms.find('select[name="track-trace-page-shipment-center"] option').map((_, option) => $(option).attr('value')).get();
  if (!centres.includes(centre)) throw new SchemaError(PROVIDER, `${PROVIDER} tracker no longer offers the centre`);
  return { header, token };
}

/** A shipment or parcel number as the reply prints it, in groups: "499 001 00000001 16". */
function printedNumber(text: string): string {
  const digits = /^[\d ]{14,24}$/.test(text) ? text.replace(/ /g, '') : '';
  if (!PRINTED.test(digits)) throw new SchemaError(PROVIDER, `${PROVIDER} printed an invalid number`);
  return digits;
}

/** A scan's date and minute as one wall time, checked as a real date and time. The page gives no zone. */
function wallClock(shown: string): string {
  const match = CLOCK.exec(paddedDate(shown));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  const [day, month, year, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (year < 2000 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || minute > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  }
  return `${match[3]}-${match[2]}-${match[1]}T${match[4]}:${match[5]}:00`;
}

interface Scan { parcel: string | null; local: string; index: number; event: CarrierEvent }

/** The scans under the history's heading: a clock, then the depot and the wording, under each parcel's number. */
function readScans($: CheerioAPI, lists: Cheerio<Element>): { scans: Scan[]; parcels: string[] } {
  const scans: Scan[] = [];
  const parcels: string[] = [];
  let parcel: string | null = null;
  let clock: string | null = null;
  for (const node of lists.children().toArray()) {
    const child = $(node);
    const tag = node.tagName.toLowerCase();
    if (tag === 'p' && clock === null) {
      const match = PARCEL.exec(clean(child.text(), 80));
      if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} history layout changed`);
      parcel = printedNumber(match[1]!.trim());
      // A parcel is listed once, and every scan comes under one when any does.
      if (parcels.includes(parcel) || scans.length && !parcels.length) throw new SchemaError(PROVIDER, `${PROVIDER} history layout changed`);
      parcels.push(parcel);
    } else if (tag === 'dt' && clock === null) {
      clock = wallClock(clean(child.text(), 40));
    } else if (tag === 'dd' && clock !== null) {
      const places = child.children('em');
      const wordings = child.children('span');
      if (places.length > 1 || wordings.length !== 1) throw new SchemaError(PROVIDER, `${PROVIDER} scan layout changed`);
      const location = clean(places.text(), 120).replace(/\s*:$/, '');
      const description = clean(wordings.text(), 200);
      if (!description) throw new SchemaError(PROVIDER, `${PROVIDER} returned a scan without wording`);
      if (scans.length >= MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
      const stage = stageOf(description);
      scans.push({ parcel, local: clock, index: scans.length, event: {
        local_time: clock,
        ...(location ? { location } : {}),
        description,
        ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}),
      } });
      clock = null;
    } else {
      throw new SchemaError(PROVIDER, `${PROVIDER} history layout changed`);
    }
  }
  if (clock !== null) throw new SchemaError(PROVIDER, `${PROVIDER} history layout changed`);
  return { scans, parcels };
}

/** A detail of the shipment by its label, or '' when the reply does not give it once. */
function detail($: CheerioAPI, list: Cheerio<Element>, label: RegExp): string {
  const terms = list.children('dt').filter((_, term) => label.test(clean($(term).text(), 40)));
  return terms.length === 1 ? clean(terms.next('dd').text(), 160) : '';
}

/**
 * The fragment the tracking form shows for a centre and eight digits. The reply must print the
 * shipment asked for; a shipment number covers every parcel and a parcel number only that parcel.
 * The destination is the recipient's postcode and town, and the weight the whole shipment's. The
 * sender's town and the references are not read.
 */
export function parseExpressOneMe(html: string, raw: string): CarrierResult {
  const asked = expressOneMeNumber(raw);
  if (isBlockPage(html)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const $ = load(html);
  const titles = $('p.tracking-result-title');
  if (!titles.length) {
    const notices = $('div.alert > p');
    if (notices.length === 1 && NOT_FOUND.test(clean(notices.text(), 200))) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an unexpected reply`);
  }
  const lists = $('dl');
  if (titles.length !== 1 || !lists.length) throw new SchemaError(PROVIDER, `${PROVIDER} tracking reply changed`);
  const labels = lists.first().children('dt').filter((_, label) => SHIPMENT_LABEL.test(clean($(label).text(), 40)));
  const values = labels.next('dd');
  if (labels.length !== 1 || values.length !== 1) throw new SchemaError(PROVIDER, `${PROVIDER} did not name the shipment`);
  const printed = printedNumber(clean(values.text(), 40));
  if (printed.slice(0, 14) !== asked.shipment) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);

  const { scans, parcels } = readScans($, lists.slice(1));
  if (parcels.some((parcel) => parcel.slice(0, 14) !== asked.shipment)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);
  let chosen = scans;
  // Whether the scans chosen are the whole shipment's, which the status above them describes.
  let whole = true;
  if (asked.number !== asked.shipment) {
    if (parcels.length ? !parcels.includes(asked.number) : printed !== asked.number) {
      throw new IndeterminateError(PROVIDER, `${PROVIDER} listed no parcel with that number`);
    }
    if (parcels.length) chosen = scans.filter((scan) => scan.parcel === asked.number);
    whole = parcels.length <= 1;
  }

  const seen = new Set<string>();
  const kept = chosen.filter(({ event }) => {
    // Parcels of one shipment can share a scan; it is kept once.
    const identity = JSON.stringify([event.local_time, event.location ?? '', event.description]);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
  // Newest first; equal clocks keep the page's order.
  kept.sort((left, right) => right.local.localeCompare(left.local) || left.index - right.index);
  const events = kept.map(({ event }) => event);

  const heading = clean(titles.children('span').first().text(), 120);
  const told = whole && heading ? stageOf(heading) : null;
  if (!events.length) {
    if (!told || !ENDED.has(told.stage)) throw new NoHistoryError(PROVIDER);
    return { status: languageStageStatus(told.stage), current_stage: told.stage, current_stage_source: told.source,
      last_status_text: heading, last_update: null, expected_delivery: null, summary_only: true, events: [] };
  }
  // "81000, <town>"
  const destination = detail($, lists.first(), DESTINATION_LABEL).split(',').map((part) => part.trim()).filter(Boolean).join(' ');
  const [, units, decimals = '0'] = (whole && KILOGRAMS.exec(detail($, lists.first(), WEIGHT_LABEL))) || [];
  const weight = units ? Number(`${units}.${decimals}`) : 0;
  const newest = events[0]!;
  const scanned = events.find((event) => event.stage);
  // The status decides a delivery, a return or a problem the scans have not shown yet, and
  // whether one parcel's ended journey ends its shipment.
  const several = asked.number === asked.shipment && parcels.length > 1;
  const fromHeading = Boolean(told && told.stage !== scanned?.stage
    && (ENDED.has(told.stage) || several && ENDED.has(scanned?.stage ?? '')));
  const stage = (fromHeading ? told!.stage : scanned?.stage) as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: fromHeading ? told!.source : scanned!.stage_source! } : {}),
    last_status_text: fromHeading ? heading : newest.description!,
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    ...(destination ? { receiver_address: destination } : {}),
    ...(weight ? { weight_kg: weight } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
