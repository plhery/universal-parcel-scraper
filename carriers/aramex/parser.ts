import { load } from '../../core/transport/html.js';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { withoutInternalRows } from '../../core/result/internalRows.js';
import { classifyWording, languageStageStatus, type ClassifiedStatus } from '../../core/status/index.js';
import { fromLooseFormat } from '../../core/time/fields.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { aramexForwarding, classifyAramexStatus, isAramexCustomsReference, isAramexNote } from './status.js';

// Aramex's own numbers are digits. A shipper may print its own instead: its prefix and digits, up to 30 characters.
const NUMBER = /^(?:\d{10,12}|(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*\d)[A-Z0-9]{6,30})$/;

export function normalizeAramexNumber(raw: string): string {
  const number = raw.replace(/[\s.-]/g, '').toUpperCase();
  if (!NUMBER.test(number)) throw new InvalidInputError('Aramex', "Aramex requires a ten- to twelve-digit shipment number or a shipper's own of letters and digits");
  return number;
}

export function aramexDetailUrl(html: string, number: string): string {
  const requested = normalizeAramexNumber(number);
  const $ = load(html);
  const matches = $('a.shipment-card').filter((_, card) => clean($(card).find('.shipment-num h5').text(), 64) === requested);
  if (!matches.length) {
    if ($('.track-shipment-list h5').toArray().some(e => clean($(e).text(), 300) === 'No results found with current selection, please enter a different tracking number.')) {
      throw new NotFoundError('Aramex');
    }
    throw new SchemaError('Aramex', 'Aramex did not return the requested shipment card');
  }
  if (matches.length !== 1) throw new SchemaError('Aramex', 'Aramex returned ambiguous shipment cards');
  const url = new URL(matches.attr('href') ?? '', 'https://www.aramex.com');
  if (url.origin !== 'https://www.aramex.com' || url.pathname !== '/track/details' || !url.searchParams.get('q') || url.username || url.password || url.hash) {
    throw new SchemaError('Aramex', 'Aramex returned an invalid detail link');
  }
  return url.href;
}

export function aramexDetailRedirect(location: string, original: string): string {
  const bound = new URL(original);
  const url = new URL(location, bound);
  if (url.origin !== bound.origin || !/^\/[a-z]{2}\/en\/track\/details$/.test(url.pathname)
    || url.search !== bound.search || url.username || url.password || url.hash) {
    throw new SchemaError('Aramex', 'Aramex returned an invalid detail redirect');
  }
  return url.href;
}

export function parseAramex(html: string, number: string): CarrierResult {
  const requested = normalizeAramexNumber(number);
  const $ = load(html);
  const identifiers = $('.shipment-info .shipment-num h5');
  if (identifiers.length !== 1 || clean(identifiers.text(), 64) !== requested) throw new SchemaError('Aramex', 'Aramex returned a different shipment detail');
  const tables = $('table.collected');
  // A shipment record Aramex has created before it has the parcel: no scan table, and the progress rail stands at
  // its first step, Created, under the page's empty date for the latest update.
  if (!tables.length && $('.shipment-progess-point.start.current').length === 1 && !$('.shipment-progess-point.current:not(.start)').length) {
    throw new NoHistoryError('Aramex', 'Aramex lists the shipment record without a scan yet', { reason: 'listed' });
  }
  if (tables.length !== 1 || !tables.find('th.col-activity').length) throw new SchemaError('Aramex');
  const rows = tables.find('tr');
  if (rows.length > 500) throw new SchemaError('Aramex', 'Aramex returned excessive shipment history');
  const read: CarrierEvent[] = [];
  const seen = new Set<string>();
  rows.each((_, row) => {
    if (!$(row).children('td').length) return;
    if ($(row).find('td.activity').length !== 1) throw new SchemaError('Aramex', 'Aramex returned an incomplete scan row');
    const description = clean($(row).find('td.activity').text(), 500);
    if (!description) throw new SchemaError('Aramex', 'Aramex returned a scan with no description');
    const day = clean($(row).find('.date-time .date').text(), 32);
    const clock = clean($(row).find('.date-time .time').text(), 16);
    // Parsing in UTC validates the calendar digits only. The resulting wall
    // time carries no offset because this cross-border portal does not give one.
    const clockText = [day, clock].filter(Boolean).join(' ');
    const parsed = fromLooseFormat(clockText, 'dd MMM yy HH:mm', { locale: 'en', zone: 'UTC' });
    const local = parsed.isValid ? parsed.toISO({ includeOffset: false, suppressMilliseconds: true }) : null;
    const location = placeOf(clean($(row).find('.addr .city').text(), 120), clean($(row).find('.addr .country').text(), 80));
    const key = `${local ?? clockText}\u0000${description}\u0000${location}`;
    if (seen.has(key)) return;
    seen.add(key);
    const mapped = classifyAramexStatus(description);
    read.push({ description, ...(location ? { location } : {}), ...(local ? { local_time: local, ...officeClock(local, location) } : clockText ? { provider_time_text: clockText } : {}), ...(mapped ? { stage: mapped.stage } : {}) });
  });
  if (!read.length) throw new IndeterminateError('Aramex', 'Aramex returned no shipment history');
  const events = withoutInternalRows(read, (event) => isAramexCustomsReference(event.description ?? ''));
  // Contact notes, payments and checks stage nothing; the newest other scan
  // gives the status, its words and its time.
  const lead = events.find((event) => !isAramexNote(event.description ?? ''));
  const latest = lead ?? events[0]!;
  const mapped = currentStatus(lead?.description ?? '');
  const service = detail($, 'Shipment Type');
  // The weight covers the whole shipment, so it is read only for a single item.
  const weight = detail($, 'Number of Items') === '1' ? weightKg(detail($, 'Weight')) : null;
  // The progress rail names the destination's country and city.
  const destinations = $('.dest-info .country');
  const destination = destinations.length === 1 ? clean(destinations.text(), 80) : '';
  const code = destination ? countryCode(destination) : null;
  const towns = $('.dest-info .city');
  const town = towns.length === 1 ? clean(towns.text(), 120) : '';
  return { status: mapped?.status ?? 'unknown', ...(mapped ? { current_stage: mapped.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null, last_update_local: latest.local_time ?? null,
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    ...(weight !== null ? { weight_kg: weight } : {}),
    ...(code ? { destination_country: code } : destination ? { destination_country_name: destination } : {}),
    ...(town ? { receiver_address: town } : {}),
    ...deliveryPartner(events, requested),
    events: events.slice(0, 100) };
}

// What stands where a row has no town: a notice's "Aramex Update", Aramex's own name, and a stand-in ("00000-Dummy").
const NO_TOWN = /^(?:aramex(?: update)?|(?:\d+-)?dummy)$/i;
/** A row's place from its two cells, either of which can hold town and country both. */
const placeOf = (...cells: string[]): string => cells.flatMap((cell) => cell.split(',')).map((part) => part.trim())
  .filter((part) => part && !NO_TOWN.test(part)).join(', ');

/** The carrier the newest hand-over names, once the catalog knows it, and that carrier's number. */
function deliveryPartner(events: readonly CarrierEvent[], requested: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const forwarding = events.map((event) => aramexForwarding(event.description ?? '')).find(Boolean);
  const carrier = forwarding && carrierIdFromPartner(forwarding.name);
  if (!carrier || carrier === 'aramex' || forwarding.number === requested) return {};
  return { delivery_carrier: carrier, delivery_tracking_number: forwarding.number };
}

function currentStatus(description: string): ClassifiedStatus | undefined {
  const mapped = classifyAramexStatus(description);
  if (mapped) return mapped;
  const worded = classifyWording(description);
  return worded.source === 'none' ? undefined : { status: languageStageStatus(worded.stage), stage: worded.stage };
}

/**
 * The export office's clock: New York's summer time in winter too. Read on New York's own clock, its scan stood on the
 * page up to half an hour before it happened. The portal's other scans keep the digits of their place.
 */
const NEW_YORK_OFFICE = /^New York Office, United States$/i;
function officeClock(local: string, location: string): Pick<CarrierEvent, 'time' | 'time_zone' | 'time_zone_basis'> {
  return NEW_YORK_OFFICE.test(location) ? { time: `${local}-04:00`, time_zone: 'Etc/GMT+4', time_zone_basis: 'carrier' } : {};
}

/** The value beside one of the page's labelled shipment details, such as "Shipment Type". */
function detail($: ReturnType<typeof load>, title: string): string {
  const values = $('.shipment-details-title').filter((_, element) => clean($(element).text(), 40) === title)
    .map((_, element) => clean($(element).siblings('.shipment-details-data').first().text(), 80)).get();
  return values.length === 1 ? values[0]! : '';
}

/** "0.5 KG" or "0.15 LB" in kilograms, to the gram; anything else is not read. */
function weightKg(value: string): number | null {
  const match = /^(\d+(?:\.\d+)?)\s*(KG|LB)$/i.exec(value);
  const amount = match ? Number(match[1]) : Number.NaN;
  if (!match || !Number.isFinite(amount) || amount <= 0) return null;
  const grams = Math.round((match[2]!.toUpperCase() === 'LB' ? amount * 0.45359237 : amount) * 1000);
  return grams > 0 ? grams / 1000 : null;
}
