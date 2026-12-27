
import { DateTime } from 'luxon';
import { readerLanguage, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { carrierLinkRules, matchesDomain } from '../../core/catalog/linkRules.js';
import { isValidHermesParcelNumber, normalizeTrackingNumber, parseTrackingInput } from '../../core/detection/index.js';
import { InvalidInputError, NotFoundError, SchemaError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { dayHours, pickupHours, type PickupHours } from '../../core/result/pickupHours.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { runSteps } from '../../core/runner/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { workingDayAfter } from '../../core/time/workingDays.js';
import { clean, fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import {
  COLLECTED_AT_POINT, DELIVERED_ABROAD, GOING_BACK, hermesGermanyMilestone, hermesGermanyRowMilestone, IGNORED_BOOKING_STATUS, IN_PARCELBOX, IN_SAFE_PLACE, LINE_HANDOVER, type Milestone,
  NEXT_WORKING_DAY, NOT_COLLECTED_ABROAD, ON_ITS_WAY, RETURN_HANDOVER, RETURN_LEG, SENT_BACK, TAKEN_FROM_PARCELBOX, TAKEOVER,
} from './status.js';

// Public recipient protocol inspected 2026-09-08:
// https://gcp-prd.my-deliveries.de/tnt/bundle/tnt-bundle-v2.js
// Separate from Hermes Einrichtungs-Service (myhes.de). The postcode-protected
// address endpoint is deliberately not called.
const API = 'https://api.my-deliveries.de/tnt/v2/shipments/search/';
const PROVIDER = 'Hermes Germany tracking';
const CARRIER = 'Hermes Germany';
const DEFAULT_TIMEOUT_MS = 15_000;
const SHOP_READY_ABROAD = 'INTERNATIONAL_PUDO_READY_FOR_COLLECTION';
const ABROAD_SORTED = 'INTERNATIONAL_SORTED';
const SHOP_ECHO_MS = 30 * 60_000;

export interface HermesGermanyOptions {
  timeoutMs?: number;
  /** Test seam; production uses the global fetch. */
  fetcher?: typeof fetch;
  userAgent?: string;
  recorder?: StepRecorder;
}

export { STATUSES } from './status.js';

function etaDate(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString().slice(0, 10);
  }
  const raw = clean(value, 64);
  if (!raw) return null;
  const parsed = DateTime.fromISO(raw, { setZone: true });
  if (parsed.isValid) return parsed.toISODate();
  const millis = Date.parse(raw);
  return Number.isFinite(millis) ? new Date(millis).toISOString().slice(0, 10) : null;
}

type Estimate = Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'>;

/** The first working day after a scan's, on Berlin's clock: Hermes delivers from Monday to Saturday. */
const nextWorkingDay = (timestamp: number): string =>
  workingDayAfter(DateTime.fromMillis(timestamp, { zone: 'Europe/Berlin' }).toISODate()!, 'DE', { saturdays: true });

/**
 * The delivery Hermes forecasts, between `forecast`'s two UTC instants. Ends that span a whole
 * Berlin day give the day, a narrower slot within one day its two instants on Berlin's clock,
 * and ends on two days those days.
 */
function forecastEstimate(value: unknown): Estimate | null {
  if (!isRecord(value)) return null;
  const at = (raw: unknown) => {
    const text = clean(raw, 64);
    const time = text ? DateTime.fromISO(text, { zone: 'utc' }).setZone('Europe/Berlin') : null;
    return time?.isValid ? time : null;
  };
  const from = at(value.deliveryTimeFromUTC);
  const to = at(value.deliveryTimeToUTC);
  if (!from || !to) return from || to ? { expected_delivery: (from ?? to)!.toISODate() } : null;
  if (to < from) return null;
  if (to.equals(from)) return { expected_delivery: from.toISODate() };
  // An end a millisecond before a minute, as a day's 23:59:59.999, closes at that minute.
  const end = to.millisecond === 999 ? to.plus({ milliseconds: 1 }) : to.startOf('second');
  const start = from.startOf('second');
  const lastDay = end.minus({ milliseconds: 1 }).toISODate();
  if (start.toISODate() !== lastDay) return { expected_delivery_from: start.toISODate(), expected_delivery: lastDay };
  if (start.equals(start.startOf('day')) && end.equals(start.plus({ days: 1 }).startOf('day'))) return { expected_delivery: lastDay };
  return { expected_delivery_from: start.toISO({ suppressMilliseconds: true }), expected_delivery: end.toISO({ suppressMilliseconds: true }) };
}

/** Kept as a named class: the grouped live suite asserts this error's name. */
export class HermesGermanyTrackingError extends NotFoundError {
  constructor() {
    super(CARRIER);
    this.name = 'HermesGermanyTrackingError';
  }
}

export function normalizeHermesGermanyNumber(raw: string): string {
  const value = raw.toUpperCase().replace(/[\s.-]/g, '');
  if (!/^(?=.*\d)[A-Z0-9]{8,20}$/.test(value)) {
    throw new InvalidInputError(CARRIER, 'Hermes Germany requires an 8-to-20-character tracking number');
  }
  return value;
}

/** The kinds of address that are Hermes's own pickup points: a ParcelShop and a Hermes Box. */
const POINT_ADDRESSES: ReadonlySet<unknown> = new Set(['PARCELSHOP', 'PARCELBOX']);

/**
 * The ParcelShop or Hermes Box holding the parcel, or the one it was collected
 * from: its name, street and town, as the tracking page puts them together.
 * Any other address type is the recipient's or a neighbour's (`addressee`).
 */
function pickupPointOf(parcel: Record<string, unknown>, latest: { metadata?: Milestone; event: CarrierEvent }): string | null {
  const address = isRecord(parcel.address) ? parcel.address : {};
  if (!POINT_ADDRESSES.has(address.addressType)) return null;
  const atPoint = latest.metadata?.stage === 'ready_for_pickup'
    || COLLECTED_AT_POINT.has(String(latest.event.provider_code));
  if (!atPoint) return null;
  const line = (...parts: unknown[]) => parts.map((part) => clean(part, 120)).filter(Boolean).join(' ');
  // A box writes its name in two fields; a shop's is in the last name's.
  const name = address.addressType === 'PARCELBOX' ? line(address.firstName, address.lastName) : line(address.lastName);
  if (!name) return null;
  return [name, line(address.street, address.houseNumber), line(address.zipCode, address.city)].filter(Boolean).join('\n');
}

/**
 * When the German ParcelShop or Hermes Box is open: an entry for each weekday from Monday, 1, with its hours or
 * `closed`. A day in two entries has a break, and one without an entry is not told.
 */
function pointHours(address: unknown): PickupHours | null {
  if (!isRecord(address) || address.country !== 'DEU' || !Array.isArray(address.businessHours) || !address.businessHours.every(isRecord)) return null;
  const days: Record<string, unknown>[] = address.businessHours;
  const week = [1, 2, 3, 4, 5, 6, 7].map((weekday) => {
    const entries = days.filter((entry) => entry.weekday === weekday);
    if (entries.length === 1 && entries[0]!.closed === true) return entries[0]!.openFrom || entries[0]!.openTill ? null : [];
    return entries.length && entries.every((entry) => !entry.closed) ? dayHours(entries.map((entry) => [entry.openFrom, entry.openTill] as const)) : null;
  });
  return week.some((day) => day?.length) ? pickupHours({ time_zone: 'Europe/Berlin', read_at: new Date().toISOString(), week }) : null;
}

/**
 * Whom the reply's address block names when it is not a pickup point's: the recipient and their address, and beside
 * them the neighbour who took the parcel, in fields of their own. What the block names for a parcel left at the
 * agreed safe place is not known to be a person, so it gives the address alone.
 */
function addressee(parcel: Record<string, unknown>, latest: { event: CarrierEvent }): Pick<CarrierResult, 'receiver_name' | 'receiver_address' | 'signed_by'> {
  const address = isRecord(parcel.address) ? parcel.address : {};
  const type = clean(address.addressType, 40);
  if (POINT_ADDRESSES.has(type)) return {};
  const name = clean(address.lastName, 120) || clean(address.name, 120);
  const lines = [clean(address.street, 120), [clean(address.zipCode, 16), clean(address.city, 80)].filter(Boolean).join(' ')].filter(Boolean);
  const neighbour = latest.event.stage === 'delivered' && ['NEIGHBOUR', 'EDL_NEIGHBOUR'].includes(type)
    ? [address.neighbourFirstName, address.neighbourLastName].map((part) => clean(part, 60)).filter(Boolean).join(' ') : '';
  return {
    ...(neighbour ? { signed_by: neighbour } : {}),
    ...(name && type !== 'DROPOFF' && latest.event.provider_code !== IN_SAFE_PLACE ? { receiver_name: name } : {}),
    ...(lines.length ? { receiver_address: lines.join('\n') } : {}),
  };
}

// Rows carry no location field, but their wording, in English or German,
// names the depot, the destination region or country, or the ParcelShop's address.
const DEPOT_PLACES = [
  /\btaken over by Hermes in (.+?) and is prepared\b/i,
  /\bprepared in (.+?) for further shipping\b/i,
  /\barrived in the destination region (.+?)\.?$/i,
  /^Die Sendung wurde von Hermes in (.+?) übernommen\b/i,
  /^Die (?:Sendung|Retoure) wurde in (.+?) für den Weiterversand vorbereitet\b/i,
  /\bin der Zielregion (.+?) angekommen\b/i,
];
const COUNTRY_PLACES = [
  /\barrived in the destination country (.+?)(?: and is prepared\b|\.?$)/i,
  /\bfor further shipping \(([^()]+)\)/i,
  /\bim Zielland (.+?) angekommen\b/i,
  /\bfür den Weiterversand vorbereitet \(([^()]+)\)/i,
];
// The town after the postcode closing a ParcelShop's address, before the
// collection deadline the ready-for-pickup wording appends or the German verb.
const SHOP_TOWN = /,\s*\d{5}\s+([^\d,]+?)(?:\s+max\.\s.*|\s+abgegeben|\s+erfolgreich abgeholt)?\.?\s*$/;

/**
 * Where a row's wording puts the parcel. Hermes's own depots and ParcelShops
 * are in Germany. A partner's scan (`INTERNATIONAL_…`) names the country after
 * its depot, "prepared in EXEMPLEVILLE for further shipping (France)",
 * or the country alone.
 */
function wordedPlace(text: string, code: string): string | null {
  const place = (pattern: RegExp) => clean(pattern.exec(text)?.[1], 120);
  const country = COUNTRY_PLACES.map(place).find(Boolean) ?? '';
  const partner = code.startsWith('INTERNATIONAL_');
  for (const pattern of DEPOT_PLACES) {
    const depot = place(pattern);
    if (depot && partner) return country ? `${depot}, ${country}` : depot;
    if (depot) return `${depot}, Germany`;
  }
  if (country) return country;
  const town = code.startsWith('PARCELSHOP_') ? place(SHOP_TOWN) : '';
  return town ? `${town}, Germany` : null;
}

/**
 * The partner abroad Hermes handed the parcel to and its number there, from the
 * link the tracking page shows as the international delivery partner. Both stand
 * when the catalog's link rules read them from it, on a host of that carrier's
 * own links. The link is never followed.
 */
function internationalPartner(view: Record<string, unknown>): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const link = clean(view.internationalTrackingLink, 2_000);
  let host: string;
  try { host = new URL(link).hostname.toLowerCase(); } catch { return {}; }
  const match = parseTrackingInput(link);
  if (match.source !== 'link' || match.confidence !== 'high' || match.carrier === 'unknown' || match.carrier === 'hermes-de'
    || !carrierLinkRules(match.carrier).some((rule) => rule.domains.some((domain) => matchesDomain(host, domain)))) return {};
  const number = normalizeTrackingNumber(match.trackingNumber).toUpperCase();
  return /^[A-Z0-9]{4,40}$/.test(number) ? { delivery_carrier: match.carrier, delivery_tracking_number: number } : {};
}

/**
 * A 14-digit number the search answers with one parcel under another barcode is
 * a reference, which the search resolves to its parcel as the tracking page does.
 * With `references`, that one parcel answers and names its own barcode. The
 * barcode check digit cannot tell the two apart: one reference in ten passes it,
 * as a Deutsche Bahn luggage order did. A barcode asked with a leading zero too
 * many is answered under the barcode itself, the parcel's own number, so
 * recognition takes it as tracking does.
 */
export function parseHermesGermanyResponse(payload: unknown, trackingNumber: string, { references = false } = {}): CarrierResult {
  const requested = normalizeHermesGermanyNumber(trackingNumber);
  if (!Array.isArray(payload) || !payload.every(isRecord)) {
    throw new SchemaError(CARRIER, 'Hermes Germany returned an invalid tracking response');
  }
  if (!payload.length) throw new HermesGermanyTrackingError();
  const parcels = payload.filter((entry) => entry.barcode === requested);
  const barcode = payload.length === 1 && typeof payload[0]!.barcode === 'string' ? payload[0]!.barcode : '';
  const padded = /^0\d{14}$/.test(requested) && barcode === requested.slice(1) && isValidHermesParcelNumber(barcode);
  const reference = !parcels.length && (padded || references && /^\d{14}$/.test(requested)
    && /^(?=.*\d)[A-Z0-9]{8,20}$/.test(barcode));
  if (reference) parcels.push(payload[0]!);
  if (parcels.length !== 1) throw new SchemaError(CARRIER, 'Hermes Germany returned a different or ambiguous shipment');
  const progress = parcels[0]!.parcelProgress;
  if (!Array.isArray(progress) || !progress.length || progress.length > 500) {
    throw new SchemaError(CARRIER, 'Hermes Germany returned an invalid tracking history');
  }
  const seen = new Set<string>();
  const events: Array<{ event: CarrierEvent; timestamp: number; metadata?: Milestone }> = [];
  for (const entry of progress) {
    if (!isRecord(entry) || typeof entry.timestamp !== 'string'
      || typeof entry.parcelStatus !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(entry.parcelStatus)) {
      throw new SchemaError(CARRIER, 'Hermes Germany returned an invalid tracking event');
    }
    const date = firstOccurrence(DateTime.fromISO(entry.timestamp, { zone: 'Europe/Berlin', setZone: true }));
    if (!date.isValid) throw new SchemaError(CARRIER, 'Hermes Germany returned an invalid event date');
    const time = date.toUTC().toISO();
    const identity = `${time}|${entry.parcelStatus}`;
    if (seen.has(identity) || IGNORED_BOOKING_STATUS.has(entry.parcelStatus)) continue;
    seen.add(identity);
    // historyText is the carrier's display wording; the `status` field only
    // carries generic HAPPY/FINISHED buckets and is never display text.
    const rawText = clean(entry.historyText);
    const metadata = hermesGermanyRowMilestone(entry.parcelStatus, rawText);
    const location = wordedPlace(rawText, entry.parcelStatus);
    events.push({
      timestamp: date.toMillis(),
      metadata,
      event: {
        time,
        description: rawText || metadata?.description || 'Hermes tracking update',
        ...(location ? { location } : {}),
        // An unmapped code is left to the shared wording classifier.
        ...(metadata ? { stage: metadata.stage } : {}),
        provider_code: entry.parcelStatus,
      },
    });
  }
  if (listsNewestFirst(events.map(({ event }) => event)) === false) events.reverse();
  events.sort((a, b) => b.timestamp - a.timestamp);
  let uncollected = false;
  let sentBack = false;
  let goingBack = false;
  let shopReadyAt: number | null = null;
  let onItsWay = false;
  for (const entry of [...events].reverse()) {
    const code = entry.event.provider_code;
    // Hermes taking over a parcel already on its way to it from abroad is the line's hand-over, in transit.
    if (onItsWay && TAKEOVER.has(String(code))) {
      entry.metadata = LINE_HANDOVER;
      entry.event.stage = LINE_HANDOVER.stage;
    }
    onItsWay ||= code === ON_ITS_WAY;
    // The partner abroad sorting the parcel minutes after the shop reported it ready for collection
    // tells that receipt again: a notice that keeps the parcel waiting at the shop.
    if (code === ABROAD_SORTED && shopReadyAt !== null && entry.timestamp - shopReadyAt <= SHOP_ECHO_MS) {
      entry.metadata = hermesGermanyMilestone(SHOP_READY_ABROAD);
      Object.assign(entry.event, { stage: 'ready_for_pickup', stage_source: 'none' });
      continue;
    }
    shopReadyAt = code === SHOP_READY_ABROAD ? entry.timestamp : null;
    if (entry.event.provider_code === NOT_COLLECTED_ABROAD) uncollected = true;
    else if ((uncollected && entry.event.provider_code === DELIVERED_ABROAD) || (sentBack && RETURN_LEG.has(String(entry.event.provider_code)))
      || (goingBack && entry.metadata?.stage === 'in_transit')) {
      entry.metadata = RETURN_HANDOVER;
      Object.assign(entry.event, { stage: RETURN_HANDOVER.stage, return_state: 'under_way' });
    } else if (entry.metadata?.stage === 'exception' && GOING_BACK.has(String(code))) entry.event.return_state = 'under_way';
    sentBack ||= SENT_BACK.has(entry.metadata?.stage ?? '');
    // The fourth missed round announces the return, yet Hermes can take the parcel out to its recipient again.
    if (code === 'DELIVERY_TOUR_STARTED') goingBack = false;
    else goingBack ||= GOING_BACK.has(String(code));
  }
  const latest = events[0];
  if (!latest) throw new HermesGermanyTrackingError();
  const parcel = parcels[0] as Record<string, unknown>;
  const attributes = isRecord(parcel.parcelAttributes) ? parcel.parcelAttributes : {};
  const atg = isRecord(parcel.atg) ? parcel.atg : {};
  // On a return the company is where the parcel goes: null drops the sender an earlier check named.
  const company = clean(atg.companyName);
  const sender = !company ? {} : { sender_name: attributes.directionEnum === 'RETURN' ? null : company };
  // `parcelAttributes.deliveredTimestamp` records a delivery that happened, never an estimate.
  const day = etaDate(parcel.eta ?? parcel.deliveryForecast);
  const forecast = forecastEstimate(parcel.forecast) ?? (day ? { expected_delivery: day } : null);
  // A round that missed the recipient or ran out of time is repeated on the next working day, unless Hermes forecasts a later one.
  const repeated = NEXT_WORKING_DAY.has(String(latest.event.provider_code)) ? nextWorkingDay(latest.timestamp) : null;
  const eta = repeated && !(forecast?.expected_delivery && forecast.expected_delivery.slice(0, 10) >= repeated) ? { expected_delivery: repeated } : forecast;
  // The tracking page offers the Hermes Box pickup code while
  // `readyForParcelBoxCollection` is true: the parcel waits in the locker,
  // even when the newest row or the delivered flag reads as a delivery.
  // Once Hermes clears it, a box delivery that is still the newest row has
  // been taken out.
  const view = isRecord(parcel.viewParameters) ? parcel.viewParameters : {};
  const partner = internationalPartner(view);
  const named = addressee(parcel, latest);
  const boxReady = view.readyForParcelBoxCollection;
  const latestCode = latest.event.provider_code;
  const readsDelivered = !latest.metadata || latest.metadata.stage === 'delivered';
  const inBox = latestCode === IN_PARCELBOX ? boxReady !== false
    : boxReady === true && readsDelivered && latestCode !== TAKEN_FROM_PARCELBOX;
  const takenOut = latestCode === IN_PARCELBOX && boxReady === false;
  if (inBox) {
    latest.metadata = hermesGermanyMilestone(IN_PARCELBOX);
    latest.event.stage = 'ready_for_pickup';
  }
  const deliveredByCode = latest.metadata?.status === 'delivered' || takenOut;
  // The flag stands in for a delivery code not mapped yet; a mapped row that says
  // otherwise, as a return handed back to the sender, keeps its own stage.
  const deliveredByFlag = attributes.delivered === true && readsDelivered;
  const delivered = !inBox && (deliveredByCode || deliveredByFlag);
  if (!latest.metadata && !delivered) {
    return {
      status: 'unknown',
      last_status_text: latest.event.description,
      last_update: latest.event.time,
      expected_delivery: null,
      timezone: 'Europe/Berlin',
      ...sender,
      ...(reference ? { canonical_tracking_number: barcode } : {}),
      ...named,
      ...partner,
      events: events.slice(0, 100).map(({ event }) => event),
    };
  }
  const status = delivered ? 'delivered' as const : latest.metadata!.status;
  const stage = takenOut ? 'delivered' : latest.metadata?.stage ?? (delivered ? 'delivered' : 'in_transit');
  const deliveredAt = delivered ? latest.event.time : null;
  const pickupPoint = pickupPointOf(parcel, latest);
  const hours = pickupPoint && stage === 'ready_for_pickup' ? pointHours(parcel.address) : null;
  return {
    status,
    current_stage: stage,
    last_status_text: latest.event.description,
    last_update: latest.event.time,
    ...(delivered || stage === 'returned' || !eta ? { expected_delivery: null } : eta),
    timezone: 'Europe/Berlin',
    ...sender,
    ...(deliveredAt && status === 'delivered' ? { delivered_at: deliveredAt } : {}),
    ...(pickupPoint ? { pickup_point: pickupPoint } : {}),
    ...(hours ? { pickup_hours: hours } : {}),
    ...(reference ? { canonical_tracking_number: barcode } : {}),
    ...named,
    ...partner,
    events: events.slice(0, 100).map(({ event }) => event),
  };
}

export class HermesGermanyTracker {
  readonly timeoutMs: number;
  readonly #fetcher: typeof fetch | undefined;
  readonly #userAgent: string;
  readonly #recorder: StepRecorder;

  constructor(options: number | HermesGermanyOptions = {}) {
    const { timeoutMs = DEFAULT_TIMEOUT_MS, fetcher, userAgent, recorder } = typeof options === 'number'
      ? { timeoutMs: options, fetcher: undefined, userAgent: undefined, recorder: undefined }
      : options;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('Hermes Germany timeout must be positive');
    this.timeoutMs = timeoutMs;
    this.#fetcher = fetcher;
    this.#userAgent = userAgentOf(userAgent);
    this.#recorder = recorder ?? NOOP_RECORDER;
  }

  /**
   * `references` takes a reference's parcel; recognition, which claims the number, asks for the barcode itself.
   * `language` words the scans: German, or English as the page's English route asks.
   */
  async fetch(trackingNumber: string, context: TrackingContext = {}, references = false, language: 'de' | 'en' = 'en'): Promise<CarrierResult> {
    const number = normalizeHermesGermanyNumber(trackingNumber);
    // Recorded as a step, so that a recognition ask shows in the consumer's lookups as a lookup does.
    return runSteps({ carrier: 'hermes-de', budgetMs: context.budgetMs ?? this.timeoutMs, signal: context.signal,
      recorder: this.#recorder }, [{ id: 'direct', run: async ({ signal, remainingMs }) => {
      const { response, bytes } = await fetchBounded(`${API}${encodeURIComponent(number)}`, {
        signal,
        headers: {
          Accept: 'application/json',
          'X-Language': language,
          Referer: 'https://www.myhermes.de/',
          'User-Agent': this.#userAgent,
        },
      }, {
        provider: PROVIDER,
        timeoutMs: Math.max(1, Math.floor(Math.min(this.timeoutMs, remainingMs))),
        maxBytes: 750_000,
        allowHttpError: true,
        ...(this.#fetcher ? { fetcher: this.#fetcher } : {}),
      });
      if (response.status === 404) throw new HermesGermanyTrackingError();
      if (!response.ok) throw new UpstreamHttpError(PROVIDER, response.status);
      return parseHermesGermanyResponse(parseJsonBytes(bytes, PROVIDER), number, { references });
    } }]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new HermesGermanyTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'hermes-de',
    recordsSteps: true,
    steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, context, true, readerLanguage(input, ['de']) ?? 'en'),
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context)),
  };
};
