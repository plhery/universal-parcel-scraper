/**
 * JLog's tracking page, `jlog.co.za/tracking/{reference}/`, which the server renders whole. A
 * shipment's page states it twice: a schema.org `ParcelDelivery` in JSON-LD, with the reference, a
 * status and its events newest first (each a clock with its offset in `availableFrom` and the
 * wording in `accessCode`), and a journey of the same events, each with its wording, the hub or
 * town and a day. A shipment not yet collected has no event and a notice in place of the journey.
 * A reference the tracker does not hold gets HTTP 404 and an error card repeating it.
 *
 * The page also shows the sender's and the receiver's towns and the receiver's name; none of
 * them is read.
 */
import { load, type CheerioAPI } from '../../core/transport/html.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, countryCode, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { jlogStage } from './status.js';

export const PROVIDER = 'JLog';
export const CARRIER = 'jlog';
export const TIMEZONE = 'Africa/Johannesburg';
// A page with six events is about 32 kB, half of it inline styles.
export const JLOG_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 200;

// The page's form takes four to 32 letters, digits and hyphens; the facade drops the hyphens.
const NUMBER = /^[A-Z0-9]{4,32}$/;
// `2026-06-01 13:30:44+02:00`: a clock with the offset the carrier states.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ([01]\d|2[0-3]):([0-5]\d):([0-5]\d)([+-](?:0\d|1[0-4]):[0-5]\d)$/;
// The notice in place of the journey while a shipment waits for its collection.
const AWAITING = /^Awaiting collection\b/;
const NOT_FOUND = /^No shipment found$/i;
// Bot checks and firewall refusals that could stand in for the page. Every page loads
// Cloudflare's passive script from `/cdn-cgi/challenge-platform/`, which is no check.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required!|Access Denied)|g-recaptcha|h-captcha/i;

/** A JLog reference: four to 32 letters and digits, upper-cased. */
export function normalizeJlogNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'JLog references are four to 32 letters and digits');
  return number;
}

/** The page's `ParcelDelivery`, or null when it has none. */
function parcelDelivery($: CheerioAPI): Record<string, unknown> | null {
  const found = $('script[type="application/ld+json"]').toArray().flatMap((script) => {
    let value: unknown;
    try {
      value = JSON.parse($(script).text());
    } catch {
      throw new SchemaError(PROVIDER, 'JLog returned invalid structured data');
    }
    return isRecord(value) && value['@type'] === 'ParcelDelivery' ? [value] : [];
  });
  if (found.length > 1) throw new SchemaError(PROVIDER, 'JLog returned two shipments');
  return found[0] ?? null;
}

function readClock(value: unknown): string | null {
  const match = CLOCK.exec(clean(value, 40));
  if (!match) return null;
  const year = Number(match[1]);
  const day = year >= 2001 && year <= 2100 ? calendarDay(year, Number(match[2]), Number(match[3])) : null;
  return day ? explicitOffsetTime(`${day}T${match[4]}:${match[5]}:${match[6]}${match[7]}`)?.iso ?? null : null;
}

/** The journey's places, newest first, as the page lists them under each wording. */
function journey($: CheerioAPI): { description: string; location: string }[] {
  return $('.jl-journey .jl-timeline .jl-event').toArray().map((row) => ({
    description: clean($(row).find('.jl-event-desc').first().text(), 300),
    location: clean($(row).find('.jl-event-loc').first().text(), 120),
  }));
}

/** The recipient the page's own block names, with the town and the country's code under it. */
function recipient($: CheerioAPI): Pick<CarrierResult, 'receiver_name' | 'receiver_address' | 'destination_country'> {
  const block = $('.jl-courier-block').filter((_, node) => clean($(node).find('.jl-block-label').first().text(), 40) === 'Receiver').first();
  const name = clean(block.find('.jl-block-value').first().text(), 120);
  const place = clean(block.find('.jl-block-meta').first().text(), 160);
  const code = /,\s*([A-Z]{2})$/.exec(place)?.[1];
  const country = code ? countryCode(code) : null;
  return { ...(name ? { receiver_name: name } : {}), ...(place ? { receiver_address: place } : {}), ...(country ? { destination_country: country } : {}) };
}

function readEvents(delivery: Record<string, unknown>, $: CheerioAPI): CarrierEvent[] {
  const rows = delivery.deliveryEvents;
  if (rows === undefined) return [];
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, 'JLog returned an invalid history');
  const places = journey($);
  // The journey lists the structured data's events in its order; anything else is another page.
  if (places.length !== rows.length) throw new SchemaError(PROVIDER, 'JLog returned a journey that does not match its history');
  const read = rows.map((row, index) => {
    if (!isRecord(row) || row['@type'] !== 'DeliveryEvent') throw new SchemaError(PROVIDER, 'JLog returned an invalid event');
    const time = readClock(row.availableFrom);
    const description = clean(row.accessCode, 300);
    if (!time || !description) throw new SchemaError(PROVIDER, 'JLog returned an invalid event');
    const place = places[index]!;
    if (place.description !== description) throw new SchemaError(PROVIDER, 'JLog returned a journey that does not match its history');
    const stage = jlogStage(description);
    const event: CarrierEvent = {
      time, description,
      ...(place.location ? { location: place.location } : {}),
      ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}),
    };
    return { event, index, at: Date.parse(time) };
  });
  // Newest first, as listed; events of one instant keep the page's order.
  return read.sort((left, right) => right.at - left.at || left.index - right.index).map(({ event }) => event);
}

/**
 * The tracking page for one reference, with the HTTP status it came with: 200 for a shipment,
 * 404 for the error card of a reference the tracker does not hold.
 */
export function parseJlog(html: string, raw: string, status = 200): CarrierResult {
  const number = normalizeJlogNumber(raw);
  const $ = load(html);
  const delivery = parcelDelivery($);
  const shown = clean($('.jl-hero .jl-waybill, .jl-card--error .jl-waybill').first().text(), 64);
  if (!delivery) {
    const error = $('.jl-card--error');
    if (error.length === 1 && NOT_FOUND.test(clean(error.find('.jl-eta-date').first().text(), 80))) {
      if (!shown) throw new SchemaError(PROVIDER, 'JLog returned a page without the reference asked');
      if (normalizeTrackingNumber(shown) !== number) throw new IndeterminateError(PROVIDER, 'JLog answered for another reference');
      throw new NotFoundError(PROVIDER, 'JLog does not know this reference');
    }
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'JLog answered with a browser check');
    // Another missing page is a moved route, not a missing shipment.
    if (status === 404) throw new TransportError(PROVIDER, 'JLog tracking page moved', { status });
    throw new SchemaError(PROVIDER, 'JLog returned an unexpected page');
  }
  if (status !== 200) throw new SchemaError(PROVIDER, 'JLog returned a shipment with an error status');

  const stated = clean(delivery.trackingNumber, 64);
  if (!stated || !shown) throw new SchemaError(PROVIDER, 'JLog returned a page without the reference asked');
  if (normalizeTrackingNumber(stated) !== number || normalizeTrackingNumber(shown) !== number) {
    throw new IndeterminateError(PROVIDER, 'JLog answered for another reference');
  }
  if ($('.jl-journey').length !== 1) throw new SchemaError(PROVIDER, 'JLog returned a shipment without its journey');

  const events = readEvents(delivery, $);
  const newest = events[0];
  if (!newest) {
    // The page's notice while the shipment waits for its collection; its status pill says in transit.
    const notice = clean($('.jl-journey .jl-empty').first().text(), 200);
    if (!AWAITING.test(notice)) throw new SchemaError(PROVIDER, 'JLog returned a shipment without events');
    const stage = jlogStage('Awaiting collection');
    if (!stage) throw new SchemaError(PROVIDER, 'JLog status map lost its awaiting collection');
    return {
      status: languageStageStatus(stage.stage), current_stage: stage.stage, current_stage_source: stage.source,
      last_status_text: 'Awaiting collection', last_update: null, expected_delivery: null, timezone: TIMEZONE,
      ...recipient($), summary_only: true, events: [],
    };
  }
  const current = events.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: null,
    timezone: TIMEZONE,
    ...recipient($),
    events,
  };
}
