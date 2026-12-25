import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { DateTime } from 'luxon';
import { carrierLinkRules, matchesDomain } from '../../core/catalog/linkRules.js';
import { normalizeTrackingNumber, parseTrackingInput } from '../../core/detection/index.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, countryCode, countryTimeZone, firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { ficStage } from './status.js';

export const PROVIDER = 'FedEx International Connect';
export const CARRIER = 'fedex-international-connect';
export const FIC_MAX_BYTES = 512 * 1024;

// Three letters for the shipper, four digits, the country it sends from and eleven digits.
const NUMBER = /^[A-Z]{3}\d{4}[A-Z]{2}\d{11}$/;
// A partner post's number in the UPU layout, as Royal Mail's: two letters, nine digits and its country.
const PARTNER_NUMBER = /^[A-Z]{2}\d{9}[A-Z]{2}$/;
const NO_RECORD = 'Sorry we have no record of your reference on file at this time';
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// "22nd Nov 2025 15:10:00", on the clock of the place that scanned it.
const CLOCK = /^(\d{1,2})(?:st|nd|rd|th) ([A-Za-z]{3}) (\d{4}) ([01]\d|2[0-3]):([0-5]\d):([0-5]\d)$/;
const HANDOVER = /^RECEIVED BY PARTNER CARRIER$/i;
// Spring is PostNL's service abroad: its rows are PostNL's scans in the Netherlands until the parcel lands.
const DUTCH_PARTNER = 'spring-gds';
const DUTCH_CLOCK = 'Europe/Amsterdam';
// "ARRIVED IN COUNTRY / NON EU PRESENTED TO CUSTOMS": an arrival, or goods from outside the Union shown to customs.
const ARRIVED_IN_COUNTRY = '204';
// What the partner scans in the destination country alone, for a parcel whose arrival there got no row: the hub, the depot and
// the office there, the release by customs, and by its stage the receipt by customs, the round and the delivery.
const LANDED_CODES: ReadonlySet<string | undefined> = new Set([ARRIVED_IN_COUNTRY, '247', '201', '206', '433']);
const LANDED_STAGES: ReadonlySet<string | undefined> = new Set<Stage>(['customs', 'out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered']);
const EUROPEAN_UNION: ReadonlySet<string> = new Set(['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU',
  'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK']);
// Canada Post's customs facility, where FIC presents the parcel to Canadian customs, "CANADA POST CORPORATION
// FACILITY, TORONTO-A", and the airport it lands at before, "MONTREAL / PIERRE ELLIOTT TRUDEAU INTERNATIONAL
// AIRPORT". Their rows come in UTC. FIC and providers listed them before the town's clock reached them, and the
// facility's match Canada Post's own scans of the parcel only in UTC.
const CANADIAN_ENTRY = /^(?:CANADA POST CORPORATION FACILITY\b|MONTREAL \/ PIERRE ELLIOTT TRUDEAU\b)/i;

/** Whether an FIC scan's place is one whose rows FIC gives in UTC: Canada Post's facility or Montreal's airport. */
export const ficUtcPlace = (location: string): boolean => CANADIAN_ENTRY.test(location.trim());

/** An FIC tracking number, the one recognition asks about. */
export function normalizeFicNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) {
    throw new InvalidInputError(PROVIDER, 'FedEx International Connect numbers are three letters, four digits, a country code and eleven digits');
  }
  return number;
}

/**
 * A number a lookup asks the tracker: an FIC tracking number, or the number of the partner post that delivers
 * the parcel in the UPU layout, which the tracker finds the parcel by too. A shipper's reference is not asked.
 */
export function normalizeFicQuery(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  return PARTNER_NUMBER.test(number) ? number : normalizeFicNumber(raw);
}

function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const month = match ? MONTHS.indexOf(match[2]!.toLowerCase()) + 1 : 0;
  const day = match && month ? calendarDay(Number(match[3]), month, Number(match[1])) : null;
  if (!day) throw new SchemaError(PROVIDER, 'FedEx International Connect returned an invalid scan clock');
  return `${day}T${match![4]}:${match![5]}:${match![6]}`;
}

/**
 * From "RECEIVED BY PARTNER CARRIER" on, the scans without a place are the
 * partner's, on its clock, and the destination's zone stands in for it: a
 * Dutch post's scans for Hungary came on Central European summer time, and the
 * London time of FIC's British hub before them put them an hour late. They are
 * read in the destination's zone when it keeps one clock, and otherwise stay
 * local. Spring's are on PostNL's clock up to the first scan in the country, where
 * Spring's own page has the same scans.
 */
function partnerClocks(events: CarrierEvent[], destination: string | null, partnerId: string | undefined): CarrierEvent[] {
  const zone = countryTimeZone(destination);
  const first = (scan: (event: CarrierEvent) => boolean) => events.filter(scan)
    .map((event) => event.local_time ?? event.time!.slice(0, 19)).sort()[0];
  const handover = first((event) => HANDOVER.test(event.description!));
  if (!handover) return events;
  // FIC's hub in Britain presents parcels to customs too, before the hand-over.
  const landed = first((event) => (event.local_time ?? event.time!) >= handover && (LANDED_CODES.has(event.provider_code) || LANDED_STAGES.has(event.stage)));
  return events.map((event) => {
    if (event.location || event.local_time! < handover) return event;
    const dutch = partnerId === DUTCH_PARTNER && (!landed || event.local_time! < landed);
    const kept = dutch ? DUTCH_CLOCK : zone;
    const time = kept && firstOccurrence(DateTime.fromISO(event.local_time!, { zone: kept })).toISO({ suppressMilliseconds: true });
    return time ? { ...event, time, time_zone: kept, time_zone_basis: dutch ? 'carrier' : 'destination' } : event;
  });
}

/**
 * A parcel sent from one country of the European Union to another passes no customs, so code 204 is its arrival. A scan
 * outside the Union, as at FIC's British hub, "BASILDON, GB", brings customs back.
 */
function arrivalsInsideUnion(events: CarrierEvent[], origin: string, destination: string | null): CarrierEvent[] {
  if (!destination || ![origin, destination].every((country) => EUROPEAN_UNION.has(country))) return events;
  const abroad = events.some((event) => {
    const country = /, ([A-Z]{2})$/.exec(event.location ?? '')?.[1];
    return country && !EUROPEAN_UNION.has(country);
  });
  return abroad ? events : events.map((event) => event.provider_code === ARRIVED_IN_COUNTRY && event.stage === 'customs'
    ? { ...event, stage: 'in_transit' } : event);
}

/** The label and value pairs of the parcel's details table. */
function detailFields($: CheerioAPI, table: Cheerio<AnyNode>): Map<string, Cheerio<AnyNode>> {
  const fields = new Map<string, Cheerio<AnyNode>>();
  table.find('th').each((_, th) => {
    const label = clean($(th).text(), 60).replace(/:$/, '');
    if (!label) return;
    if (fields.has(label)) throw new SchemaError(PROVIDER, 'FedEx International Connect returned ambiguous parcel details');
    fields.set(label, $(th).next('td'));
  });
  return fields;
}

/**
 * The partner that delivers the parcel and its number: the carrier whose own
 * tracker the "View More Tracking" button opens for the number the page names
 * as the parcel's tracking number. A link to another site, such as PostNord's
 * DirectLink for a post's number, names none.
 */
function partner(fields: Map<string, Cheerio<AnyNode>>): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const number = normalizeTrackingNumber(clean(fields.get('Tracking Number')?.text() ?? '', 64));
  const onclick = fields.get('Carrier')?.find('input').attr('onclick') ?? '';
  const link = /window\.open\('([^']{1,2000})'/.exec(onclick)?.[1]?.replaceAll('\\/', '/');
  if (!link || !/^[A-Z0-9]{4,40}$/.test(number)) return {};
  let host: string;
  try { host = new URL(link).hostname.toLowerCase(); } catch { return {}; }
  const match = parseTrackingInput(link);
  if (match.source !== 'link' || match.confidence !== 'high' || match.carrier === 'unknown' || match.carrier === CARRIER
    || normalizeTrackingNumber(match.trackingNumber).toUpperCase() !== number
    || !carrierLinkRules(match.carrier).some((rule) => rule.domains.some((domain) => matchesDomain(host, domain)))) return {};
  return { delivery_carrier: match.carrier, delivery_tracking_number: number };
}

/** The shipper, whom code 218 names twice: "EXPECTED FROM" them at the label and "DEPARTED" them at the collection. */
const SHIPPER = /^(?:expected from|departed) (?!(?:the )?(?:client|shipper|sender|site)$)(\S.{1,79})$/i;

function shipper(events: readonly CarrierEvent[]): string {
  return events.map((event) => event.provider_code === '218' ? SHIPPER.exec(event.description ?? '')?.[1] ?? '' : '')
    .find((name) => /\p{L}/u.test(name)) ?? '';
}

/**
 * The tracker's page for one number: a "Shipment Details" block headed with
 * the number asked, then the parcel's "Shipment History", newest first. Only a
 * parcel whose FIC tracking number is the whole number asked is read, or for a
 * partner's number, an FIC parcel whose tracking number, the partner's, is. The
 * shipper's reference and the partner's local number are not read. A post's
 * number whose button names no carrier is the parcel's international number.
 */
export function parseFic(html: string, raw: string): CarrierResult {
  const number = normalizeFicQuery(raw);
  const $ = load(html);
  const blocks = $('div.BodyBlock');
  const details = blocks.filter((_, block) => /^Shipment Details\b/.test(clean($(block).children('h4').first().text(), 120)));
  if (details.length !== 1) throw new SchemaError(PROVIDER, 'FedEx International Connect returned no single parcel');
  const heading = clean(details.children('h4').first().text(), 120).replace(/^Shipment Details\s*#?\s*/, '');
  if (normalizeTrackingNumber(heading) !== number) throw new SchemaError(PROVIDER, 'FedEx International Connect returned a different parcel');
  const table = details.find('table.display-ml');
  if (!table.length) {
    if (clean(details.text(), 1_000).endsWith(NO_RECORD)) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, 'FedEx International Connect returned no parcel details');
  }
  if (table.length !== 1) throw new SchemaError(PROVIDER, 'FedEx International Connect returned ambiguous parcel details');
  const fields = detailFields($, table);
  const field = (label: string) => normalizeTrackingNumber(clean(fields.get(label)?.text() ?? '', 64));
  const fic = field('FIC Tracking Number');
  if (NUMBER.test(number) ? fic !== number : !NUMBER.test(fic) || field('Tracking Number') !== number) {
    throw new SchemaError(PROVIDER, 'FedEx International Connect returned a different parcel');
  }
  const histories = blocks.filter((_, block) => clean($(block).children('h4').first().text(), 60) === 'Shipment History');
  if (histories.length > 1) throw new SchemaError(PROVIDER, 'FedEx International Connect returned ambiguous histories');
  const rows = histories.find('tr').filter((_, row) => $(row).children('td').length > 0);
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'FedEx International Connect returned an oversized history');
  const parsed: CarrierEvent[] = [];
  const seen = new Set<string>();
  rows.each((_, row) => {
    const cells = $(row).children('td');
    if (cells.length !== 4) throw new SchemaError(PROVIDER, 'FedEx International Connect returned an incomplete scan row');
    const description = clean(cells.eq(1).text(), 300);
    const code = clean(cells.eq(2).text(), 8);
    if (!description || (code && !/^\d{1,4}$/.test(code))) throw new SchemaError(PROVIDER, 'FedEx International Connect returned an incomplete scan');
    const local = wallClock(clean(cells.eq(0).text(), 40));
    const location = clean(cells.eq(3).text(), 120);
    // A scan a partner reports twice is listed as two rows; it is one scan.
    const key = JSON.stringify([local, code, description, location]);
    if (seen.has(key)) return;
    seen.add(key);
    const stage = ficStage(code || null, description);
    const clock = ficUtcPlace(location) ? { time: `${local}Z`, time_zone: 'UTC', time_zone_basis: 'carrier' } : { local_time: local };
    parsed.push({ ...clock, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) });
  });
  if (!parsed.length) throw new NoHistoryError(PROVIDER);
  const country = countryCode(clean(fields.get('Destination')?.text() ?? '', 60));
  const delivery = partner(fields);
  // The number's two letters are the country the shipper sends from.
  const events = partnerClocks(arrivalsInsideUnion(parsed, fic.slice(7, 9), country), country, delivery.delivery_carrier);
  const newest = events[0]!;
  const staged = events.find((event) => event.stage);
  const service = clean(fields.get('Service')?.text() ?? '', 80);
  const weight = /^(\d{1,4}(?:\.\d{1,3})?) kg$/i.exec(clean(fields.get('Weight')?.text() ?? '', 20))?.[1];
  const international = field('Tracking Number').toUpperCase();
  const sender = shipper(events);
  return {
    status: staged ? languageStageStatus(staged.stage as Stage) : 'unknown',
    ...(staged ? { current_stage: staged.stage, current_stage_source: staged.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    ...(weight && Number(weight) > 0 ? { weight_kg: Number(weight) } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...delivery,
    ...(!delivery.delivery_carrier && international !== number && isValidS10TrackingNumber(international) ? { international_tracking_number: international } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
