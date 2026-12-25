import { load, type CheerioAPI } from '../../core/transport/html.js';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, zonedTime, type ParsedTime } from '../../core/time/index.js';
import { MHI_LAYOUT } from './number.js';
import { mhiStage } from './status.js';

export const PROVIDER = 'MHI';
export const CARRIER = 'mhi';
// A tracking page with a long history is under fifty kilobytes.
export const MHI_MAX_BYTES = 1024 * 1024;

// The courier's number beside the link to its tracker.
const PARTNER_NUMBER = /^[A-Z0-9]{6,40}$/;
// The query parameter of that link holding the recipient's postcode, and a postcode's shape.
const POSTCODE_PARAMETER = /^(?:zip|zip_?code|post_?code|postal_?code|plz)$/i;
const POSTCODE = /^[A-Z0-9](?:[A-Z0-9 -]{0,8}[A-Z0-9])?$/i;
// Only Canada writes its postcodes in this shape: "A1A 1A1".
const CANADIAN_POSTCODE = /^[A-Z]\d[A-Z] ?\d[A-Z]\d$/i;
const UNKNOWN = /^No details found for Tracking Code, or Tracking Code not recognised\b/;
// "24 Oct 2026" and "08:36": the event's day and minute.
const CLOCK_FORMAT = 'd MMM yyyy HH:mm';
/** What the page writes for a scan without a place: "not available", which would otherwise read as Namibia's code. */
const NO_PLACE = /^N\/?A$/i;
const MINUTE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
// The page writes every scan on British time, a courier's abroad included: GLS dates its own scans of the
// same parcel an hour later on the clock of Poland and of the Netherlands.
const ZONE = 'Europe/London';
// Firewall and bot-check pages that could stand in for the tracker's own.
const BLOCK = /<title>\s*(?:Just a moment|Attention Required|Access Denied)|_cf_chl_opt|cf-turnstile|challenge-platform|captcha/i;
const MAX_EVENTS = 500;
const HOUR_MS = 3_600_000;

/** An MHI tracking number, as stored: without the dashes its older labels print. */
export function normalizeMhiNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!MHI_LAYOUT.test(number)) {
    throw new InvalidInputError(PROVIDER, 'MHI numbers are MHI, three digits and a W, WBB, P or SHP series number or twelve digits');
  }
  return number;
}

/** A firewall or bot-check page in place of the tracker's own. */
export function isBlockPage(body: string): boolean {
  return BLOCK.test(body.slice(0, 64_000));
}

function text($: CheerioAPI, element: Parameters<CheerioAPI>[0]): string {
  return $(element).text().replace(/\s+/g, ' ').trim();
}

/** An event's day and minute, on British time. */
function scanTime(day: string, minute: string): ParsedTime {
  const parsed = MINUTE.test(minute) ? zonedTime(`${day} ${minute}`, CLOCK_FORMAT, ZONE, { locale: 'en-GB' }) : null;
  if (!parsed || parsed.timestamp < Date.UTC(2000)) throw new SchemaError(PROVIDER, 'MHI returned an invalid event time');
  return parsed;
}

/** The courier beside the link to its tracker, with its number when that differs. */
function onwardCourier($: CheerioAPI, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const blocks = $('.itemcarrier');
  if (blocks.length !== 1) return {};
  const reference = normalizeTrackingNumber(text($, blocks.find('strong').first())).toUpperCase();
  let url: URL;
  try {
    url = new URL(blocks.find('a[href]').first().attr('href') ?? '');
  } catch {
    return {};
  }
  // Only a courier the link's address names, for the number beside it, is a hand-off.
  const partner = ['https:', 'http:'].includes(url.protocol) && PARTNER_NUMBER.test(reference) && url.href.toUpperCase().includes(reference)
    ? carrierIdFromPartner('', url.href) : undefined;
  if (!partner || partner === CARRIER || partner === 'unknown') return {};
  return { delivery_carrier: partner, ...(reference !== number ? { delivery_tracking_number: reference } : {}) };
}

/** The recipient's postcode, which the link to the courier's tracker carries. */
function linkPostcode($: CheerioAPI): string {
  const blocks = $('.itemcarrier');
  if (blocks.length !== 1) return '';
  let url: URL;
  try {
    url = new URL(blocks.find('a[href]').first().attr('href') ?? '');
  } catch {
    return '';
  }
  const codes = [...url.searchParams].filter(([name]) => POSTCODE_PARAMETER.test(name)).map(([, value]) => value.trim());
  return codes.length === 1 && POSTCODE.test(codes[0]!) ? codes[0]! : '';
}

/**
 * An untracked item's number at the destination's post, which the page offers
 * in place of a courier. The post that gave it serves the country its suffix
 * names, so that is where the item goes.
 */
function localPostNumber($: CheerioAPI): Pick<CarrierResult, 'delivery_tracking_number' | 'destination_country'> {
  const offered = $('.tracking-type-container').children('div').toArray()
    .some((element) => /\blocal poster number\b/i.test(text($, element)));
  if (!offered) return {};
  const numbers = $('.tracking-type-container .bg').toArray().map((element) => text($, element).toUpperCase())
    .filter((value) => isValidS10TrackingNumber(value));
  return numbers.length === 1 ? { delivery_tracking_number: numbers[0]!, destination_country: numbers[0]!.slice(-2) } : {};
}

/** The country the scan "Arrival in destination country" is placed in, the last part of its location. */
function arrivalCountry(events: readonly CarrierEvent[]): string | null {
  const arrival = events.find((event) => /^arrival in destination country$/i.test(event.description ?? ''));
  return countryCode(arrival?.location?.split(',').at(-1));
}

const AT_RECIPIENT = new Set(['out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered']);

/** The country of the parcel's first round, pick-up point or delivery, by its name: two letters are a province as often. */
function recipientCountry(events: readonly CarrierEvent[]): string | null {
  return events.filter((event) => AT_RECIPIENT.has(event.stage ?? '')).map((event) => event.location?.split(',').at(-1)?.trim() ?? '')
    .filter((name) => name.length > 2).map(countryCode).filter(Boolean).at(-1) ?? null;
}

/**
 * The tracking page MHI serves for a number. It echoes the number in its
 * search field and lists one row per event, newest first, each with a day, a
 * minute, a text, a category and a location. A number it does not know gets a
 * single row saying so, dated with the time of the search.
 *
 * Its own export scan comes first; the last-mile courier's scans follow, with
 * the courier's number beside a link to its tracker.
 */
export function parseMhi(html: string, raw: string): CarrierResult {
  const number = normalizeMhiNumber(raw);
  if (isBlockPage(html)) throw new ChallengeError(PROVIDER, 'MHI answered with a browser check');
  const $ = load(html);
  const fields = $('input#Tracking');
  if (fields.length !== 1) throw new SchemaError(PROVIDER, 'MHI returned an unexpected page');
  if (normalizeTrackingNumber(fields.attr('value') ?? '').toUpperCase() !== number) {
    throw new IndeterminateError(PROVIDER, 'MHI answered for another shipment');
  }
  const rows = $('fieldset[name="detailedInfo"] .item').toArray();
  if (rows.length === 1 && UNKNOWN.test(text($, $(rows[0]).find('.itemstatusinfo .itemkey')))) throw new NotFoundError(PROVIDER);
  if (!rows.length) throw new NoHistoryError(PROVIDER);
  if (rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, 'MHI returned an oversized history');

  const statuses = rows.map((row, index) => {
    const cell = (selector: string) => {
      const found = $(row).find(selector);
      if (found.length !== 1) throw new SchemaError(PROVIDER, 'MHI returned an invalid event');
      return text($, found);
    };
    const { iso: time, timestamp: at } = scanTime(cell('.itemdateinfo .itemkey'), cell('.itemdateinfo .itemdetail'));
    const description = cell('.itemstatusinfo .itemkey');
    if (!description) throw new SchemaError(PROVIDER, 'MHI returned an event without a text');
    if (UNKNOWN.test(description)) throw new SchemaError(PROVIDER, 'MHI returned an unexpected page');
    const place = cell('.itemlocationinfo');
    // Town, municipality, province, country: a town that names the next one too is written once.
    const location = NO_PLACE.test(place) ? '' : place.split(/\s*,\s*/).filter((part, at, parts) => part !== parts[at - 1]).join(', ');
    const category = cell('.itemstatusinfo .itemdetail');
    const staged = mhiStage(description, category);
    const event: CarrierEvent = {
      time,
      description,
      ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    return { at, index, event, category };
  });
  // The page can list a courier's scan twice, the second copy an hour after the first, in its words and
  // category, at its place or none. The first agrees to the minute with MHI's own export scan; the late
  // copy, on the Continent's clock, is left out.
  const late = new Set(statuses.filter((copy) => statuses.some((first) => copy.at - first.at === HOUR_MS
    && first.event.description === copy.event.description && first.category === copy.category
    && (!copy.event.location || copy.event.location === first.event.location))));
  const kept = statuses.filter((status) => !late.has(status));
  // Newest first; of equal clocks, the row higher on the page is the newer.
  kept.sort((left, right) => right.at - left.at || left.index - right.index);
  const events = kept.map(({ event }) => event);

  const newest = events[0]!;
  const latest = events.find((event) => event.stage);
  const stage = latest?.stage as Stage | undefined;
  const service = text($, $('.tracking-type-container .bg').first());
  const courier = onwardCourier($, number);
  const postcode = linkPostcode($);
  const destination = arrivalCountry(events) ?? (CANADIAN_POSTCODE.test(postcode) ? 'CA' : recipientCountry(events));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: latest!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: null,
    ...(stage === 'delivered' ? { delivered_at: latest!.time! } : {}),
    ...(/^(?:TRACKED|UNTRACKED)$/.test(service) ? { service_name: service === 'TRACKED' ? 'Tracked' : 'Untracked' } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(courier.delivery_carrier ? courier : localPostNumber($)),
    ...(postcode ? { receiver_address: postcode } : {}),
    events,
  };
}
