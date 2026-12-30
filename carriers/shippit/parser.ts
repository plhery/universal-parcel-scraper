import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { PROGRESS } from '../../core/result/partial.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { isDayAhead, windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { readReturnLeg } from '../../core/status/returnLeg.js';
import { explicitOffsetTime, isoTime } from '../../core/time/index.js';
import { load } from '../../core/transport/html.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { shippitRequestNumber } from './number.js';
import { shippitLabel, shippitStage } from './status.js';

export const PROVIDER = 'Shippit';
export const SHIPPIT_MAX_BYTES = 2 * 1024 * 1024;
const MAX_PARCELS = 100;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
const CODE = /^[a-z]{1,30}(?:_[a-z]{1,30}){0,5}$/;
const BLOCKED = /_cf_chl_opt|cf-turnstile|challenge-platform|g-recaptcha|h-captcha|<title>\s*(?:Just a moment|Attention Required|Access Denied)/i;
// A courier's own code in place of words: a card's or a label's number, a run's.
const BARE_CODE = /^(?=\S*\d)[A-Z0-9_-]+$/;
// The box measured again at the depot: "Reweigh:36.5x29.9x13.2 = 0.014m3".
const MEASURED = /^(?:Reweigh|Chargeable):[\d.]/i;
// Australia Post's report that it sends the parcel back: "Returned to Sender - Item not collected".
const SENT_BACK = /^Returned to sender - \S/i;

/**
 * The couriers whose number for the parcel the page gives as their own tracker takes it, by Shippit's
 * name for the service. StarTrack is Australia Post's and is tracked there.
 */
const COURIERS: Readonly<Record<string, string>> = {
  eparcel: 'australia-post', eparcel_express: 'australia-post', eparcel_metro: 'australia-post', eparcel_ondemand: 'australia-post',
  eparcel_international: 'australia-post', eparcel_international_express: 'australia-post',
  my_post_business_standard: 'australia-post', my_post_business_express: 'australia-post',
  star_track: 'australia-post', star_track_premium: 'australia-post',
  couriers_please: 'couriersplease', couriers_please_express: 'couriersplease',
  aramex_au_nz: 'aramex-au',
  toll: 'team-global-express', toll_priority: 'team-global-express', tge_standard: 'team-global-express',
  hunter_express: 'hunter-express', new_zealand_post_express: 'nz-post', sing_post_express: 'singapore-post', teleport: 'teleport',
};

// Shippit's own steps, at the shop: every other report is the courier's.
const SHOP_STEPS: ReadonlySet<string> = new Set(['order_placed', 'despatch_in_progress', 'ready_for_pickup']);

/** The scans a page's estimate still stands under, as the page shows it. */
const ESTIMATED: ReadonlySet<string> = new Set(['in_transit', 'with_customs', 'customs_on_hold', 'customs_awaiting_payment']);

/**
 * A courier's words without what they repeat: AMS eGroup joins its status, the scan's name and the place the report already
 * gives, "In Transit - In Transit - Example Town".
 */
function withoutRepeats(words: string, place: string): string {
  const parts = words.split(' - ');
  const same = (one: string | undefined, other: string) => one?.trim().toLowerCase() === other.trim().toLowerCase();
  if (parts.length > 1 && place && same(parts.at(-1), place)) parts.pop();
  return parts.filter((part, index) => !index || !same(parts[index - 1], part)).join(' - ');
}

type Row = Record<string, unknown>;

/** An optional text field; anything but a string is a changed reply. */
function text(row: Row, key: string, maxLength: number): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Shippit returned an invalid ${key}`);
  return clean(value, maxLength);
}

const record = (value: unknown): Row => (isRecord(value) ? value : {});

/**
 * The zone of an AMS eGroup scan. Shippit writes every time with the shop's offset, but AMS eGroup's digits are the clock
 * of the scan's place: with the offset, a round in New Zealand was still ahead when it was read. Its own warehouse is
 * "Sydney Australia"; a place in New Zealand is the town alone, and one with an Australian state is the shop's.
 */
function amsZone(place: string, country: string): string | null {
  if (/^Sydney Australia$/i.test(place)) return 'Australia/Sydney';
  return country === 'NZ' && place && !/(?:\bAustralia|, ?(?:ACT|NSW|NT|QLD|SA|TAS|VIC|WA))$/i.test(place) ? 'Pacific/Auckland' : null;
}

/** The order a report belongs to, as far as its reports are read by it. */
interface Order { isReturn: boolean; courier: string; country: string }

type Clock = Pick<CarrierEvent, 'time' | 'time_zone' | 'time_zone_basis'>;

/** A report's clock: the instant Shippit states, or the one its place's clock gives. */
function reportClock(datetime: unknown, code: string, place: string, { courier, country }: Order): Clock & { timestamp: number } {
  const stated = explicitOffsetTime(datetime);
  if (!stated) throw new SchemaError(PROVIDER, 'Shippit returned an invalid report time');
  const zone = /^AMS eGroup$/i.test(courier) && !SHOP_STEPS.has(code) ? amsZone(place, country) : null;
  const whole = stated.iso.replace(/\.\d+(?=[+-]|Z$)/, '');
  const placed = zone ? isoTime(whole.replace(/(?:[+-]\d{2}:\d{2}|Z)$/, ''), zone) : null;
  return placed ? { timestamp: placed.timestamp, time: placed.iso, time_zone: zone!, time_zone_basis: 'place' }
    : { timestamp: stated.timestamp, time: whole };
}

interface Report { event: CarrierEvent; timestamp: number; code: string; point: string }

/** One report of the shop or the courier, with Shippit's status, the courier's words and a clock with its offset. */
function reportOf(row: unknown, order: Order): Report {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Shippit returned an invalid report');
  const code = text(row, 'status', 80);
  if (!CODE.test(code)) throw new SchemaError(PROVIDER, 'Shippit returned a report without a status');
  // "4493:Sample Newsagency": the shop's number before its name.
  const point = text(row, 'collectionPointName', 120).replace(/^\d+:\s*/, '');
  const place = text(row, 'location', 120);
  const { timestamp, ...clock } = reportClock(row.datetime, code, place, order);
  const words = text(row, 'description', 300).replace(/^Status:\s*/i, '');
  // Read before the cut: the place can stand where the reason does, "Returned to Sender - Auckland".
  const sentBack = SENT_BACK.test(words);
  const written = withoutRepeats(words, place);
  const said = written === point || BARE_CODE.test(written) || MEASURED.test(written) ? '' : written;
  const label = shippitLabel(code, order.isReturn);
  const description = said || label || clean(code.replaceAll('_', ' '), 80);
  const staged = sentBack ? { stage: 'exception', source: 'carrier_map' } : shippitStage(code, said);
  const location = place || point;
  return { code, point, timestamp, event: {
    ...clock, description, provider_code: code,
    ...(location ? { location } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    ...(sentBack ? { return_state: 'under_way' as const } : {}),
    ...(code === 'insufficient_address' ? { address_problem: true as const } : {}),
  } };
}

/** A parcel's reports, newest first; reports of one instant keep the page's order. */
function reportsOf(parcel: unknown, order: Order): Report[] {
  if (!isRecord(parcel) || !Array.isArray(parcel.events)) throw new SchemaError(PROVIDER, 'Shippit returned a parcel without its reports');
  if (parcel.events.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Shippit returned an oversized history');
  const reports = parcel.events.map((row, index) => ({ ...reportOf(row, order), index }))
    .sort((left, right) => right.timestamp - left.timestamp || left.index - right.index);
  // A round after the courier turned the parcel back is the sender's.
  readReturnLeg(reports.map(({ event }) => event), (event) => event.return_state === 'under_way');
  return reports;
}

/** Every parcel's reports, newest first. Parcels of one order share reports, which are kept once: one stays as often as one parcel has it. */
function orderReports(parcels: readonly (readonly Report[])[]): Report[] {
  const kept = new Map<string, number>();
  return parcels.flatMap((reports) => {
    const seen = new Map<string, number>();
    return reports.filter(({ event }) => {
      const key = JSON.stringify([event.time, event.description, event.location]);
      const count = (seen.get(key) ?? 0) + 1;
      seen.set(key, count);
      if (count <= (kept.get(key) ?? 0)) return false;
      kept.set(key, count);
      return true;
    });
  }).sort((left, right) => right.timestamp - left.timestamp);
}

const stagedOf = (reports: readonly Report[]) => reports.find(({ event }) => event.stage);
/** How far a parcel has come; a problem, or no step yet, counts as least. */
const progress = (reports: readonly Report[]) => PROGRESS[stagedOf(reports)?.event.stage as Stage] ?? -1;

/** When the parcel was delivered: the first of the deliveries its history ends with. */
function deliveryTime(reports: readonly Report[]): string | null {
  let at: string | null = null;
  for (const { event } of reports) {
    if (!event.stage) continue;
    if (event.stage !== 'delivered') break;
    at = event.time!;
  }
  return at;
}

/**
 * The day or days the page says the parcel arrives: its forecast, else the last day the service
 * allows. Both are the recipient's days. A day the scans have passed is spent.
 */
function estimate(summary: Row, order: Row, reports: readonly Report[]): WindowEstimate | null {
  if (!ESTIMATED.has(reports[0]!.code)) return null;
  const range = record(summary.deliveryTimeFrame);
  const day = (value: unknown) => (typeof value === 'string' ? value.slice(0, 10) : undefined);
  const last = day(range.max) ?? day(order.expectedDeliveryDate);
  const window = windowEstimate(day(range.max) ? day(range.min) : last, last);
  return window.expected_delivery && isDayAhead(window.expected_delivery, reports.map(({ event }) => event), (event) => event.time) ? window : null;
}

/** The courier and its own number for the parcel, where that courier's tracker takes it. */
function deliveryPartner(order: Row, parcels: readonly Row[], country: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const named = COURIERS[text(record(order.courier), 'code', 80).toLowerCase()];
  if (!named) return {};
  const carrier = named === 'aramex-au' && country === 'NZ' ? 'aramex-nz' : named;
  // NZ Post's tracker takes a parcel's whole barcode, not the shipment's number that opens it.
  const field = carrier === 'nz-post' ? 'articleId' : 'courierShipmentId';
  const numbers = new Set(parcels.map((parcel) => text(parcel, field, 64).toUpperCase()));
  const [number] = numbers;
  return numbers.size === 1 && number ? { delivery_carrier: carrier, delivery_tracking_number: number } : {};
}

/**
 * The page's data: `app.shippit.com/tracking/{number}` is rendered by the server, which writes the
 * order, the shop, the courier and each parcel's reports into the page's `__NEXT_DATA__`.
 */
function pageData(html: string): { page: unknown; props: Row } {
  const state = load(html)('script#__NEXT_DATA__[type="application/json"]');
  if (state.length !== 1) {
    if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Shippit answered with a browser check');
    throw new SchemaError(PROVIDER, 'Shippit returned a page without its data');
  }
  try {
    const data: unknown = JSON.parse(state.text());
    return { page: record(data).page, props: record(record(record(data).props).pageProps) };
  } catch (cause) {
    throw new SchemaError(PROVIDER, 'Shippit returned a page with malformed data', { cause });
  }
}

/** The page of an HTTP 404: Shippit's own "Package not available", or a route that moved. */
export function parseShippitMissing(html: string): never {
  if (pageData(html).page === '/404' && /\bPackage not available\b/.test(html)) throw new NotFoundError(PROVIDER);
  throw new SchemaError(PROVIDER, 'Shippit’s tracking page moved', { status: 404 });
}

export function parseShippit(html: string, raw: string): CarrierResult {
  const number = shippitRequestNumber(raw);
  const { props } = pageData(html);
  const summary = record(props.orderSummary);
  const order = record(summary.order);
  const tracking = record(summary.tracking);
  // The page shows its "not available" view for an order it could not load, which says nothing of the number.
  if (!isRecord(summary.order) || !isRecord(summary.tracking) || tracking.success === false) {
    throw new IndeterminateError(PROVIDER, 'Shippit could not load the order');
  }
  if ([order.trackingNumber, tracking.trackingNumber].some((value) => typeof value !== 'string' || value.toUpperCase() !== number)) {
    throw new IndeterminateError(PROVIDER, 'Shippit answered for another order');
  }
  if (!Array.isArray(tracking.parcels) || tracking.parcels.length > MAX_PARCELS) {
    throw new SchemaError(PROVIDER, 'Shippit returned an order without its parcels');
  }
  const isReturn = order.returnOrder === true;
  const address = record(order.deliveryAddress);
  const country = text(address, 'countryCode', 2).toUpperCase();
  const courier = text(record(order.courier), 'name', 80);
  const parcels = tracking.parcels.map((parcel) => reportsOf(parcel, { isReturn, courier, country }));
  const tracked = parcels.filter((reports) => reports.length);
  if (!tracked.length) throw new NoHistoryError(PROVIDER, 'Shippit lists the order but holds no report yet', { reason: 'listed' });

  // One parcel's delivery does not deliver the order.
  const trailing = tracked.reduce((least, reports) => (progress(reports) < progress(least) ? reports : least));
  const reports = orderReports(tracked);
  const staged = stagedOf(trailing)?.event;
  const stage = staged?.stage as Stage | undefined;
  const newest = trailing[0]!.event;
  const last = Math.max(...tracked.map((one) => Date.parse(deliveryTime(one) ?? '')));
  const deliveredAt = stage === 'delivered' ? reports.find(({ event, timestamp }) => event.stage === 'delivered' && timestamp === last)?.event.time : undefined;
  const window = estimate(summary, order, trailing);
  const receiver = [text(address, 'suburb', 80), text(address, 'state', 40), text(address, 'postcode', 20)].filter(Boolean).join(' ');
  const shop = text(order, 'senderDisplayName', 120) || text(record(summary.merchant), 'name', 120);
  const point = stage === 'ready_for_pickup' || stage === 'delivered' ? trailing.find((report) => report.point)?.point : undefined;
  const left = stage === 'delivered' ? /^Delivered - (Left .+)$/i.exec(newest.description!)?.[1] : undefined;
  const events = reports.map(({ event }) => event);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: null,
    ...window,
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(shop && !isReturn ? { sender_name: shop } : {}),
    ...(courier ? { service_name: courier } : {}),
    ...(receiver && !isReturn ? { receiver_address: receiver } : {}),
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(left ? { delivery_note: left } : {}),
    ...deliveryPartner(order, tracking.parcels.map(record), country),
    // A booked slot, and the hours of an express or on-demand order: no reply seen holds any while the parcel is on its way.
    ...(stage === 'delivered' || stage === 'returned' ? {} : unreadEstimates({
      deliveryWindow: order.deliveryWindow, deliveryDate: order.deliveryDate, estimatedDeliveryDatetime: order.estimatedDeliveryDatetime,
      bookIn: tracking.parcels.flatMap((parcel) => (record(parcel).events as unknown[])).map((row) => record(row).bookIn).find(Boolean),
    })),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
