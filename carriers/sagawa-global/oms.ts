import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, isoTime, usStateTimeZone } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { airportTimeZone } from '../../places/index.js';
import { otherRegionZones } from '../../places/zones.js';
import { CHALLENGE } from './parser.js';
import { sagawaOmsStage } from './status.js';

export const OMS_PROVIDER = 'SAGAWA OMS';
/** The result page of SAGAWA OMS's tracker, Sagawa's tracker for parcels it sends abroad from Japan. */
export const SAGAWA_OMS_TRACKER = 'https://e-seller.sagawa-exp.co.jp/Track/Result';
/** The cookie the page's language menu sets: with it the page answers in English. */
export const SAGAWA_OMS_LANGUAGE_COOKIE = 'CKSNG_CURRENT_TRACK_LANG=en-US';
// The page is about 35 kB with a full history.
export const SAGAWA_OMS_MAX_BYTES = 512 * 1024;

// A row's clock, "2026-05-12 10:41:07".
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
// The panel's heading, "1. Registration Number : 300000000005", in any language.
const HEADING = /^1\.\s*\S.*?\s:\s*([A-Z0-9-]{6,40})$/i;
const STATUS = /^\[(\d{1,4})\]\s*(\S.*)$/;
const NO_DATA = /^(?:No data\.?|データがありません。?)$/i;
// A flight row's detail repeats its own clock: "• [2026-05-11 11:35:00] The flight has taken off."
const FLIGHT_CLOCK = /^(?:•\s*)?\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]\s*/;
const LAST_MILE = /^Last Mile Provider\s*:\s*(\S.*)$/i;
// The codes whose detail names a place rather than a scan: the shipper's booking, the warehouse
// in Japan, and the destination country on arrival and clearance.
const PLACE_CODES = new Set(['10', '20', '30', '200', '400']);
const SHIPPER = /^shipper$/i;
// The rows whose place is the destination country alone: the flight's arrival and the clearance.
const LANDING_CODES = new Set(['200', '400']);
// The delivering carrier's gateway, by its airport ("RECEIVED LAX Gateway"), and the state its other scans end with
// ("ARRIVED SORT FACILITY Example City CA US").
const GATEWAY = /\b([A-Z]{3}) Gateway$/;
const US_STATE = /\s([A-Z]{2}) US$/;
// A US ZIP code at the end of a delivering carrier's scan.
const ZIP = /\s+\d{5}(?:-\d{4})?$/;
const COURIER_NUMBER = /^[A-Z0-9]{10,40}$/;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** The tracker's address for one registration number, as its search form builds it. */
export function sagawaOmsLookupUrl(number: string): string {
  return `${SAGAWA_OMS_TRACKER}?mode=9&ids=${encodeURIComponent(number)}`;
}

/** The zone of a delivering carrier's scan: its gateway's, or its state's when the state keeps one. */
function carrierZone(description: string): string | null {
  const gateway = GATEWAY.exec(description)?.[1];
  if (gateway) return airportTimeZone(gateway);
  const state = US_STATE.exec(description)?.[1];
  return state && !otherRegionZones('US', state).length ? usStateTimeZone(state) : null;
}

/**
 * Dates the rows written abroad, whose clocks are not Japan's. A delivering
 * carrier's scan is on the clock of the place it names. The landing and the
 * clearance name the United States alone, and are on the clock of the gateway
 * the parcel is received at next.
 */
function dateAbroad(events: readonly CarrierEvent[]): CarrierEvent[] {
  const scans = events.map((event) => (PLACE_CODES.has(event.provider_code ?? '') ? null : carrierZone(event.description!)));
  const gateway = scans.find((zone, index) => zone && GATEWAY.test(events[index]!.description!)) ?? null;
  return events.map((event, index) => {
    const landing = LANDING_CODES.has(event.provider_code ?? '') && countryCode((event.location ?? '').replace(/\s*\(.*$/, '')) === 'US';
    const zone = scans[index] ?? (landing ? gateway : null);
    const time = zone ? isoTime(event.local_time, zone) : null;
    return time ? { ...event, time: time.iso, time_zone: zone!, time_zone_basis: scans[index] ? 'place' : 'neighbour' } : event;
  });
}

/** A row's wall clock, with no zone: the rows keep the clock of the place they were written. */
function wallClock(text: string): string {
  const match = CLOCK.exec(text);
  const parsed = match ? DateTime.fromObject({ year: Number(match[1]), month: Number(match[2]), day: Number(match[3]),
    hour: Number(match[4]), minute: Number(match[5]), second: Number(match[6]) }, { zone: 'UTC' }) : null;
  if (!parsed?.isValid) throw new SchemaError(OMS_PROVIDER, 'SAGAWA OMS returned an invalid scan time');
  return parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

/** The delivering carrier the rows name, with the courier number the shipment's table gives. */
function handOff(provider: string | undefined, courierNumber: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  if (!provider || !/^DHL\s*ec(?:ommerce)?\b/i.test(provider)) return {};
  const number = normalizeTrackingNumber(courierNumber);
  return COURIER_NUMBER.test(number) ? { delivery_carrier: 'dhl-ecommerce', delivery_tracking_number: number } : {};
}

/**
 * The page `Track/Result` renders for one registration number. A panel heads the number with its
 * newest status; under it a table names the countries, the registration, order and courier
 * numbers and the company, and a second table lists the rows newest first: a wall clock, the
 * status as a code and a label, and a detail. An unknown number is the panel with `No data.`
 */
export function parseSagawaOms(html: string, number: string): CarrierResult {
  const $ = load(html);
  const panels = $('div.panel').filter((_, node) => $(node).children('div.panel-hdr').length === 1);
  if (panels.length !== 1) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(OMS_PROVIDER, 'SAGAWA OMS answered with a browser check');
    throw new SchemaError(OMS_PROVIDER, 'SAGAWA OMS returned a page without a tracking answer');
  }
  const panel = panels.first();
  const heading = HEADING.exec(clean(panel.find('div.panel-hdr > span').first().text(), 120));
  if (!heading) throw new SchemaError(OMS_PROVIDER, 'SAGAWA OMS returned a panel without its number');
  if (normalizeTrackingNumber(heading[1]!) !== number) throw new IndeterminateError(OMS_PROVIDER, 'SAGAWA OMS answered for another number');
  const content = panel.find('div.panel-content');
  const tables = content.find('table.table-bordered');
  if (!tables.length) {
    if (NO_DATA.test(clean(content.text(), 100))) throw new NotFoundError(OMS_PROVIDER);
    throw new SchemaError(OMS_PROVIDER, 'SAGAWA OMS returned a panel without a shipment');
  }
  if (tables.length !== 2) throw new SchemaError(OMS_PROVIDER, 'SAGAWA OMS returned an invalid shipment');

  const info = tables.eq(0);
  const infoCells = info.find('tbody > tr');
  if (info.find('thead th').length !== 6 || infoCells.length !== 1) throw new SchemaError(OMS_PROVIDER, 'SAGAWA OMS returned an invalid shipment table');
  const cells = infoCells.children('td');
  if (cells.length !== 6) throw new SchemaError(OMS_PROVIDER, 'SAGAWA OMS returned an invalid shipment table');
  if (normalizeTrackingNumber(clean(cells.eq(2).text(), 64)) !== number) {
    throw new IndeterminateError(OMS_PROVIDER, 'SAGAWA OMS answered for another number');
  }
  const courierNumber = clean(cells.eq(4).text(), 64);

  const history = tables.eq(1);
  if (history.find('thead th').length !== 3) throw new SchemaError(OMS_PROVIDER, 'SAGAWA OMS returned an invalid history table');
  const rows = history.find('tbody > tr');
  if (rows.length > MAX_ROWS) throw new SchemaError(OMS_PROVIDER, 'SAGAWA OMS returned an oversized history');

  let lastMile: string | undefined;
  const seen = new Set<string>();
  const scans: CarrierEvent[] = [];
  rows.each((_, node) => {
    const row = $(node).children('td');
    if (row.length !== 3) throw new SchemaError(OMS_PROVIDER, 'SAGAWA OMS returned an invalid scan row');
    const local = wallClock(clean(row.eq(0).text(), 40));
    const status = STATUS.exec(clean(row.eq(1).text(), 200));
    if (!status) throw new SchemaError(OMS_PROVIDER, 'SAGAWA OMS returned a scan without its status');
    const [, code, label] = status as unknown as [string, string, string];
    // The detail's lines are split by <br>; the delivering carrier's name is a line of its own.
    const lines = (row.eq(2).html() ?? '').split(/<br\s*\/?>/i).map((part) => clean(load(part).text(), 300)).filter(Boolean)
      .filter((line) => {
        const named = LAST_MILE.exec(line);
        if (named) lastMile = named[1];
        return !named;
      });
    const detail = (lines[0] ?? '').replace(FLIGHT_CLOCK, '');
    const place = PLACE_CODES.has(code) && !SHIPPER.test(detail) ? detail : '';
    const description = PLACE_CODES.has(code) || !detail ? label : detail.replace(ZIP, '');
    const key = JSON.stringify([local, code, description, place]);
    if (seen.has(key)) return;
    seen.add(key);
    const staged = sagawaOmsStage(code, description);
    scans.push({ local_time: local, ...(place ? { location: place } : {}), description, provider_code: code,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  });
  if (!scans.length) throw new NoHistoryError(OMS_PROVIDER);
  const events = dateAbroad(scans);

  // The rows come newest first, by status rather than by clock: their clocks are each place's own.
  const newest = events[0]!;
  const decider = events.find((event) => event.stage);
  const stage = decider?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: decider!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.time ? {} : { last_update_local: newest.local_time }),
    expected_delivery: null,
    ...handOff(lastMile, courierNumber),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
