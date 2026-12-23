/**
 * TrackYourParcel, the tracking site of B2C Europe, Maersk's parcel business in Europe. A plain GET of its page
 * answers one parcel, by a shop's link or by the reference with the delivery country and postcode.
 */
import { load } from '../../core/transport/html.js';
import type { TrackingInput } from '../../core/adapter/index.js';
import { DELIVERY_POSTCODE, deliveryPostcodeText } from '../../core/catalog/postcode.js';
import { readTrackYourParcelUrl } from '../../core/catalog/urls.js';
import { detectCarrierMatch, normalizeTrackingNumber, parseTrackingInput } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InputRequiredError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { COUNTRY_CODES } from '../../places/alpha3.js';
import { TRACK_YOUR_PARCEL_PAGE } from './number.js';
import { trackYourParcelStage, trackYourParcelWayBack } from './status.js';

export const TRACK_YOUR_PARCEL = 'TrackYourParcel';
// The page embeds the last-mile carrier's logo, up to 80 kB, twice.
export const TRACK_YOUR_PARCEL_MAX_BYTES = 2_000_000;
const EMBEDDED_IMAGE = /data:image\/[a-z0-9.+-]{1,20};base64,[A-Za-z0-9+/=]*/gi;

const CLOCK = /^(\d{2})\/(\d{2})\/(\d{4}) ([01]\d|2[0-3]):([0-5]\d)$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required)|g-recaptcha-response|requested URL was rejected/i;
const LAST_NUMBER = 'Your tracking number:';
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** The ISO alpha-3 codes the site's form names countries by. */
const ALPHA3: ReadonlyMap<string, string> = new Map([...COUNTRY_CODES].map(([alpha3, alpha2]) => [alpha2, alpha3]));

/** The postcodes that are written with a hyphen, by country: the site matches one only as the shop gave it. */
const HYPHENATED: Readonly<Record<string, RegExp>> = { PL: /^(\d{2}) ?(\d{3})$/, PT: /^(\d{4}) ?(\d{3})$/ };

/**
 * The last-mile carriers the page names without a link the catalog reads, as catalog ids. Its names mark a new
 * integration with "(N)" and a line with its warehouse, "(LON)".
 */
const PARTNERS: Readonly<Record<string, string>> = {
  'dhl globalmail': 'dhl', 'evri int': 'evri', hermes: 'evri-uk', 'postnl top landen': 'spring-gds', yodel: 'inpost',
};

/** The steps of the page's rail, for a parcel it lists no scan of yet. */
const RAIL: Readonly<Record<string, Stage>> = {
  'order created': 'registered', 'ready to ship': 'registered', shipped: 'in_transit', 'on its way': 'in_transit', 'out for delivery': 'out_for_delivery', delivered: 'delivered',
};

/** A typed postcode as the site may hold it: as typed, then with or without its hyphen. The site ignores its spaces and case. */
function postcodeForms(postcode: string, country: string): string[] {
  const other = postcode.includes('-') ? postcode.replace(/-/g, '') : postcode.replace(HYPHENATED[country] ?? /$^/, '$1-$2');
  return [...new Set([postcode, other])];
}

/**
 * The pages to ask for a parcel, in turn: the shop's link when there is one, else the site's search for the parcel's
 * own number with the delivery country and postcode. `home` is the country of a postcode given without one.
 */
export function trackYourParcelPages(input: Pick<TrackingInput, 'number' | 'postcode' | 'postcodeCountry' | 'trackingUrl'>, home: string): string[] {
  const number = normalizeTrackingNumber(input.number);
  if (input.trackingUrl) {
    try {
      return [readTrackYourParcelUrl(input.trackingUrl, number).url];
    } catch (cause) {
      throw new InvalidInputError(TRACK_YOUR_PARCEL, 'The link is not a TrackYourParcel link for this number', { cause });
    }
  }
  const postcode = deliveryPostcodeText(input.postcode ?? '');
  if (!postcode) throw new InputRequiredError(TRACK_YOUR_PARCEL, 'postcode', 'TrackYourParcel shows a parcel only with its delivery country and postcode');
  const country = (input.postcodeCountry ?? '').trim().toUpperCase() || home;
  const alpha3 = ALPHA3.get(country);
  if (!alpha3 || !DELIVERY_POSTCODE.test(postcode)) throw new InvalidInputError(TRACK_YOUR_PARCEL, 'TrackYourParcel takes a delivery postcode and its country');
  return postcodeForms(postcode, country)
    .map((form) => `${TRACK_YOUR_PARCEL_PAGE}?${new URLSearchParams({ country: alpha3, orderref: number, postcode: form })}`);
}

/** The last-mile carrier and its number, when the catalog tracks the carrier and the number is one of its own. */
function handoff(name: string, link: string, raw: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const number = normalizeTrackingNumber(raw);
  if (!/^(?=.*\d)[A-Z0-9]{6,40}$/.test(number)) return {};
  const linked = link ? parseTrackingInput(link) : undefined;
  const named = linked?.source === 'link' && linked.carrier !== 'unknown' && normalizeTrackingNumber(linked.trackingNumber ?? '') === number
    ? linked.carrier : PARTNERS[name.replace(/\s*\([A-Z]{1,3}\)$/, '').toLowerCase()];
  return named && (detectCarrierMatch(number).candidates as string[]).includes(named)
    ? { delivery_carrier: named, delivery_tracking_number: number } : {};
}

/** The delivery address of a signed link's page: the name, the street, the house number, the postcode and town, and the country. */
function address(lines: string[]): Pick<CarrierResult, 'receiver_name' | 'receiver_address' | 'destination_country'> {
  const country = countryCode(lines.at(-1) ?? '');
  const [name, ...rest] = country ? lines.slice(0, -1) : lines;
  const town = rest.pop();
  const where = [rest.join(' '), town].filter(Boolean).join('\n');
  return { ...(name ? { receiver_name: name } : {}), ...(where ? { receiver_address: where } : {}), ...(country ? { destination_country: country } : {}) };
}

/** A scan's words: the last-mile carrier's, without the heading they may repeat, else the heading. */
function wording(heading: string, detail: string): string {
  const words = (detail.startsWith(`${heading} `) && /^\p{Lu}/u.test(detail.slice(heading.length + 1)) ? detail.slice(heading.length + 1) : detail)
    .replace(/\s*-$/, '');
  return /\p{L}/u.test(words) ? words : heading;
}

/** What a page's box holds after a label, as "Order number: 0000660804" does; empty without it. */
const labelled = (lines: readonly string[], label: string): string => lines.find((line) => line.startsWith(`${label}:`))?.slice(label.length + 1).trim() ?? '';

/**
 * The page of one parcel: its references, weight, delivery address, last-mile carrier and scans, newest first. A scan
 * has a heading, TrackYourParcel's own, and often the words of who made it; its clock names no zone, and each
 * last-mile carrier's is that carrier's own, so it stays a wall clock.
 */
export function parseTrackYourParcel(html: string, raw: string): CarrierResult {
  const number = normalizeTrackingNumber(raw);
  // Each line of a box ends at a break or at a box inside it.
  const $ = load(html.replace(EMBEDDED_IMAGE, '').replace(/\s+/g, ' ').replace(/<br\s*\/?>|<\/div>/gi, '$&\n'));
  const linesOf = (node: ReturnType<typeof $>) => node.text().split('\n').map((line) => clean(line, 300)).filter(Boolean);
  const box = (heading: string) => $('.semibold').filter((_index, node) => clean($(node).text(), 60) === heading).first().parent();
  const nothing = () => new IndeterminateError(TRACK_YOUR_PARCEL, 'TrackYourParcel shows nothing for that link, or that number, country and postcode', { reason: 'portal_not_found' });

  const information = linesOf(box('Parcel information'));
  if (!information.length) {
    if (/\b(?:No information available|Access denied)\b/.test($('body').text())) throw nothing();
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(TRACK_YOUR_PARCEL, 'TrackYourParcel answered with a browser check');
    throw new SchemaError(TRACK_YOUR_PARCEL, 'TrackYourParcel’s page has no parcel');
  }
  const order = labelled(information, 'Order number');
  const own = labelled(information, 'TYP number');
  // A link to a parcel the site no longer holds opens its page empty.
  if (!order && !own) throw nothing();
  const last = box('Last mile carrier');
  // The carrier is a logo or a link above the number, or its name before the number on the same line.
  const [lastName = '', lastNumber = ''] = (linesOf(last).find((line) => line.includes(LAST_NUMBER)) ?? '').split(LAST_NUMBER).map((part) => part.trim());
  if (![order, own, lastNumber].some((reference) => normalizeTrackingNumber(reference) === number)) {
    throw new SchemaError(TRACK_YOUR_PARCEL, 'TrackYourParcel returned a different parcel');
  }

  const rows = $('.parcel-history-line .tracking-detail').toArray();
  if (rows.length > MAX_ROWS) throw new SchemaError(TRACK_YOUR_PARCEL, 'TrackYourParcel returned an oversized history');
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const clock = CLOCK.exec(clean($(row).find('.date').first().text(), 32));
    const heading = clean($(row).find('.semibold').first().text(), 80);
    if (!clock || !heading) throw new SchemaError(TRACK_YOUR_PARCEL, 'TrackYourParcel returned an unreadable scan');
    const local = `${clock[3]}-${clock[2]}-${clock[1]}T${clock[4]}:${clock[5]}:00`;
    const lines = linesOf($(row));
    const description = wording(heading, lines.slice(lines.indexOf(heading) + 1).join(' '));
    const key = JSON.stringify([local, heading, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = trackYourParcelStage(heading, description);
    events.push({ local_time: local, description, provider_code: heading, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
      ...(trackYourParcelWayBack(heading, description) ? { return_state: 'under_way' } : {}) });
  }
  // Once a scan sends the parcel back, the scans after it are the way back to the shop, the last-mile carrier's delivery
  // to the warehouse included.
  const back = events.reduce((last, event, index) => (event.return_state || event.stage === 'returned' ? index : last), 0);
  for (const event of events.slice(0, back)) {
    const stage = event.stage === 'delivered' ? 'exception' : event.stage && returnLegStage(event.stage as Stage);
    Object.assign(event, { provider_leg: 'return', ...(stage ? { stage } : {}) });
  }

  const name = clean(last.find('img').attr('alt') || last.find('a').first().text() || lastName, 80);
  const link = /window\.open\('([^']+)'/.exec(last.find('input[onclick]').attr('onclick') ?? '')?.[1] ?? '';
  const weight = /^(\d{1,4}(?:\.\d{1,3})?) kg$/.exec(labelled(information, 'Weight'))?.[1];
  const addressAt = information.indexOf('Delivery address');
  const known = {
    ...(Number(weight) > 0 ? { weight_kg: Number(weight) } : {}),
    ...(addressAt >= 0 ? address(information.slice(addressAt + 1)) : {}),
    ...handoff(name, link, lastNumber),
  };
  const newest = events[0];
  if (!newest) {
    // Before the first scan the page shows only how far the parcel is on its rail.
    const step = clean($('.step-name.active').first().text(), 60);
    const stage = RAIL[step.toLowerCase()];
    if (!stage) throw new NoHistoryError(TRACK_YOUR_PARCEL);
    return { status: languageStageStatus(stage), current_stage: stage, current_stage_source: 'carrier_map', last_status_text: step, last_update: null,
      summary_only: true, ...known, events: [] };
  }
  const staged = events.find((event) => event.stage);
  return {
    status: staged ? languageStageStatus(staged.stage as Stage) : 'unknown',
    ...(staged ? { current_stage: staged.stage, current_stage_source: staged.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time,
    ...known,
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
