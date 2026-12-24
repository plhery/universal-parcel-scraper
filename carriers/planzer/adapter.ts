
/**
 * Planzer and Quickpac tracking.
 *
 * Planzer's own tracking app reads a keyless JSON API:
 * `api.tracking.app.planzer.ch/api/v1/shipments/{shipment}/Pak`. Quickpac's
 * 18-digit `44…` identifiers go through the same API and the same public page,
 * so one adapter serves both carrier ids (see ./README.md).
 *
 * A shipment may carry several transport positions. A parcel number reads only
 * the position whose `positionNumber` equals it, because the response can
 * include positions of other shipments in the same delivery. A shipment number
 * (the reply's own `shipmentNumber`) reads every position of that shipment.
 * The result names the shipment and its parcels (`shipment_number`,
 * `piece_numbers`) when the reply is the whole shipment's, or lists the
 * requested parcel alone.
 *
 * The link in Planzer's own messages holds a token. With it the API also names
 * the recipient, or the Planzer shop the parcel is delivered to; without it, or
 * with one it does not accept, it blanks names and streets.
 *
 * Shipments shared through a capability link are not in this API: they are
 * served by `./shared`, chosen by the factory when the parcel has a tracking
 * URL.
 *
 * Recognition makes the API lookup. Only Planzer's own not-found answers
 * unknown; a shared shipment's number, which only its link shows, fails.
 */
import { lookupBudget, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, InputRequiredError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { countryCode } from '../../core/time/index.js';
import { fetchBounded, parseJsonBytes, userAgentOf } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { isPlanzerDeliveryUrl, readPlanzerDeliveryUrl, type PlanzerDeliveryLink } from '../../core/catalog/urls.js';
import { planzerShipmentNumber } from './number.js';
import { isPlanzerSharedTrackingNumber, PlanzerSharedTracker } from './shared.js';
import { PLANZER_COLLECTED, PLANZER_STATUS, planzerDescription, planzerEventStage } from './status.js';

export { planzerShipmentNumber } from './number.js';

const PROVIDER = 'Planzer';
const UPSTREAM = 'Planzer tracking';
const SHIPMENTS_URL = 'https://api.tracking.app.planzer.ch/api/v1/shipments';
const DEFAULT_TIMEOUT_MS = 10_000;
/** The label of a parcel, and of its milestone, that waits at a pickup point. */
const READY_FOR_PICKUP = 'Ready for pickup';
/** The longest pause `fetchBounded` takes before its one replay: a 429's `Retry-After`. */
const MAX_RETRY_PAUSE_MS = 60_000;
const BASE_HEADERS = {
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
};
/** The tracking app sets this cookie on its shipments route's replies; a path it does not serve gets HTTP 401 without it. */
const OWN_REPLY_COOKIE = /(?:^|[\s,;])TnT-Correlation-Id=/i;

/**
 * Planzer's answer for a number it holds no shipment under: HTTP 404 with an
 * empty body from the tracking app, which sets its correlation cookie. Any other
 * 404, such as a proxy's error page, says nothing about the number.
 */
function notFoundAnswer(response: Response, bytes: Uint8Array): Error {
  const own = new TextDecoder().decode(bytes).trim() === ''
    && OWN_REPLY_COOKIE.test(response.headers.get('set-cookie') ?? '');
  return own ? new NotFoundError(PROVIDER)
    : new IndeterminateError(PROVIDER, 'Planzer returned an unrecognized not-found response');
}

function record(value: unknown): JsonObject {
  return isRecord(value) ? value : {};
}

function recordArray(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function measurement(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** The parcels' total weight, when each states it: Planzer sends grams. */
function weightKg(positions: readonly JsonObject[]): number | null {
  const grams = positions.map((position) => measurement(position.weightGs));
  if (grams.length === 0 || grams.some((value) => value === null)) return null;
  return Math.round(grams.reduce<number>((sum, value) => sum + value!, 0)) / 1000;
}

/** One parcel's length, width and height: Planzer sends millimetres. */
function dimensionsText(positions: readonly JsonObject[]): string | null {
  if (positions.length !== 1) return null;
  const centimetres = ['lengthMm', 'widthMm', 'heightMm'].map((key) => measurement(positions[0]![key]));
  if (centimetres.some((value) => value === null)) return null;
  return `${centimetres.map((millimetres) => Math.round(millimetres!) / 10).join(' × ')} cm`;
}

/** The delivery address's country, which Planzer names in German. */
function destination(address: unknown): Pick<CarrierResult, 'destination_country' | 'destination_country_name'> {
  const name = text(record(address).country).trim().slice(0, 60);
  if (!name) return {};
  const code = countryCode(name);
  return code ? { destination_country: code } : { destination_country_name: name };
}

// A time of day alone: "08:00:00".
const TIME_OF_DAY = /^(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/;

/**
 * The delivery day, with the hours Planzer plans to come: from the start of its window to the end of the last one, since a
 * morning and an afternoon can each have one. Hours without a start or an end say less than the day.
 */
function estimate(deliveryDay: unknown): WindowEstimate {
  const { date, timeWindowSettings } = record(deliveryDay);
  const day = text(date);
  const hours = record(timeWindowSettings);
  const at = (value: unknown) => TIME_OF_DAY.exec(text(value).trim())?.[1];
  const [start, end] = [at(hours.start), at(hours.secondEnd) ?? at(hours.end)];
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && start && end ? windowEstimate(`${day} ${start}`, `${day} ${end}`) : { expected_delivery: day || null };
}

const join = (separator: string, ...parts: unknown[]) => parts.map((part) => text(part).trim()).filter(Boolean).join(separator);

/**
 * The Planzer shop a parcel is delivered to, its name above its address: the delivery address, when Planzer says that
 * the shipment goes to one of its shops, or names that address as the shop to collect it from. It says so to the
 * holder of the link in its message alone.
 */
function pickupPoint(payload: JsonObject): string | undefined {
  const address = record(payload.deliveryAddress);
  const name = text(address.name).trim();
  const street = join(' ', address.street, address.houseNumber);
  if (!name || !street) return undefined;
  const toShop = /\bPlanzer Parcel shop\b/i.test(text(record(payload.subInformation).english))
    || [...recordArray(payload.callToAction), ...recordArray(payload.receiptSettings)].some((block) => {
      const says = text(record(block.description).english);
      return says.includes(name) && /\bPlanzer Parcel shop\b|^Collection at /i.test(says);
    });
  return toShop ? `${name}\n${join(', ', street, join(' ', address.postcode, address.city))}`.slice(0, 300) : undefined;
}

/**
 * The recipient the delivery address names, else the consignee: the name, and
 * the street, house number and the address's addition, such as a floor, above
 * the postcode and town. A shop's address is not the recipient's.
 */
function recipient(payload: JsonObject, atShop: boolean): Pick<CarrierResult, 'receiver_name' | 'receiver_address'> {
  const address = atShop ? {} : record(payload.deliveryAddress);
  const consignee = record(payload.consignee);
  const name = (join(' ', address.name) || join(' ', consignee.name)).slice(0, 120);
  const street = join(' ', address.street, address.houseNumber);
  const town = join(' ', address.postcode, address.city);
  // An addition alone is no address: the consignee's block then says more.
  const lines = street || town ? join('\n', join(', ', street, address.addition), town)
    : join('\n', consignee.street, consignee.city);
  return { ...(name ? { receiver_name: name } : {}), ...(lines ? { receiver_address: lines.slice(0, 300) } : {}) };
}

function comparableIdentifier(value: unknown): string {
  return text(value).toLocaleUpperCase('en-US').replace(/[^A-Z0-9]/g, '');
}

// The parcels of one shipment repeat each milestone seconds or minutes apart.
const SAME_MILESTONE_MS = 15 * 60_000;

function eventMillis(time: string): number {
  // Naive local timestamps with up to seven fractional digits; only differences matter.
  return Date.parse(`${time.slice(0, 19)}Z`);
}

/**
 * A parcel's milestones at a pickup point, oldest first. Planzer gives the hand-over to the point as "Ready for
 * pickup" and then "Shipped" moments later: the parcel waits there until the recipient's "Collected", so a delivery
 * between the two is the hand-over. A collection with no pickup point or delivery before it is not read as a delivery,
 * since its label can also name the sender's pickup. A round that ends as "Not delivered" while the shipment's own label
 * (`waits`) stays "Ready for pickup" leaves the parcel at the point: the label has its last word, and Planzer's page
 * keeps telling the recipient to collect it. That milestone is a notice, in the stage of the one before it.
 */
function pickupPointStages(events: CarrierEvent[], waits: boolean): CarrierEvent[] {
  const staged = [...events];
  let atPoint = false;
  let reached = false;
  // Read in time order; the rows keep the carrier's order, which orders scans of one instant.
  const chronological = events.map((event, index) => ({ event, index }))
    .sort((left, right) => text(left.event.time).localeCompare(text(right.event.time)) || left.index - right.index);
  for (const { event, index } of chronological) {
    const collected = PLANZER_COLLECTED.has(text(event.description).toLowerCase().replace(/[.!]$/, ''));
    let stage = event.stage;
    if (collected) {
      stage = reached ? 'delivered' : undefined;
      atPoint = false;
    } else if (stage === 'ready_for_pickup') {
      atPoint = reached = true;
    } else if (stage === 'delivered') {
      reached = true;
      if (atPoint) stage = 'ready_for_pickup';
    }
    const kept: CarrierEvent = { ...event, stage };
    if (!stage) delete kept.stage;
    staged[index] = kept;
  }
  if (waits) {
    const missed: number[] = [];
    for (const { index } of chronological.reverse()) {
      if (staged[index]!.stage !== 'failed_attempt') {
        if (staged[index]!.stage === 'ready_for_pickup') {
          for (const at of missed) staged[at] = { ...staged[at]!, stage: 'ready_for_pickup', stage_source: 'none' };
        }
        break;
      }
      missed.push(index);
    }
  }
  return staged;
}

/** One row per milestone the parcels share, at its first occurrence. */
function mergeParcelMilestones(events: CarrierEvent[]): CarrierEvent[] {
  const kept: CarrierEvent[] = [];
  for (const event of [...events].sort((left, right) => text(left.time).localeCompare(text(right.time)))) {
    const at = eventMillis(text(event.time));
    const repeated = kept.some((other) => other.description === event.description
      && Math.abs(eventMillis(text(other.time)) - at) <= SAME_MILESTONE_MS);
    if (!repeated) kept.push(event);
  }
  return kept;
}

/** Projects one `/shipments/{shipment}/Pak` payload. Pure: the offline tests target this. */
export function parsePlanzerTrackingResponse(value: unknown, shipmentNumber: string): CarrierResult {
  const payload = record(value);
  const overall = record(payload.overallStatus);
  const statusText = text(record(overall.text).english);
  if (!Array.isArray(payload.transportPositions)) {
    throw new SchemaError(PROVIDER, 'Planzer returned an invalid shipment response');
  }
  const positions = recordArray(payload.transportPositions);
  if (positions.length !== payload.transportPositions.length) {
    throw new SchemaError(PROVIDER, 'Planzer returned an invalid transport position');
  }
  const requested = comparableIdentifier(shipmentNumber);
  const identified = positions.filter((position) => comparableIdentifier(position.positionNumber));
  if (identified.length === 0) {
    throw new SchemaError(PROVIDER, 'Planzer did not return a shipment identifier');
  }
  const parcelPositions = identified.filter(
    (position) => comparableIdentifier(position.positionNumber) === requested,
  );
  // Looked up by shipment number: every position belongs to the requested shipment.
  const wholeShipment = parcelPositions.length === 0 && comparableIdentifier(payload.shipmentNumber) === requested;
  const matchingPositions = wholeShipment ? identified : parcelPositions;
  if (matchingPositions.length === 0) {
    throw new SchemaError(PROVIDER, 'Planzer returned a different shipment');
  }
  let events: CarrierEvent[] = [];
  for (const position of matchingPositions) {
    events.push(...pickupPointStages(recordArray(position.positionEvents).map((event) => {
      const description = text(record(event.text).english);
      const stage = planzerEventStage(description);
      if (!stage) {
        // Surface schema changes through the existing sync error monitoring;
        // never silently turn an unfamiliar historical event into a delivery.
        throw new SchemaError('Planzer', 'Planzer returned an unrecognized tracking event status');
      }
      return { time: text(event.createdAt), location: '', description: planzerDescription(description), stage };
    }), statusText === READY_FOR_PICKUP));
  }
  if (matchingPositions.length > 1) events = mergeParcelMilestones(events);
  // The shipment and its parcels. A parcel number's reply names them only when it lists that parcel alone: one
  // that holds other positions can hold another shipment's, and says nothing of which are this shipment's.
  const shipment = comparableIdentifier(payload.shipmentNumber);
  const pieces = wholeShipment ? identified.map((position) => comparableIdentifier(position.positionNumber))
    : identified.length === 1 ? [requested] : [];
  if (listsNewestFirst(events) === false) events.reverse();
  events.sort((left, right) => text(right.time).localeCompare(text(left.time)));
  // A parcel handed to a pickup point waits there until it is collected, whatever the shipment's label says.
  const waiting = events[0]?.stage === 'ready_for_pickup' ? events.find((event) => event.description === READY_FOR_PICKUP) ?? events[0] : undefined;
  const status = waiting ? 'out_for_delivery' : PLANZER_STATUS.get(statusText) ?? (statusText ? 'in_transit' : 'unknown');
  const deliveredAt = status === 'delivered' ? events.find((event) => event.stage === 'delivered')?.time : undefined;
  const weight = weightKg(matchingPositions);
  const dimensions = dimensionsText(matchingPositions);
  const point = pickupPoint(payload);
  // Where Planzer fetched the parcel: "Shipment from" on its page. Its address stays out.
  const sender = text(record(payload.pickupAddress).name).trim().slice(0, 120);
  const signer = status === 'delivered' ? text(record(payload.signature).name).trim().slice(0, 120) : '';
  // "Instructions" on the page. Its "Remark" beside them can be anybody's.
  const note = text(payload.instructions).replace(/\s+/g, ' ').trim().slice(0, 300);
  return {
    status,
    last_status_text: waiting ? waiting.description! : planzerDescription(statusText),
    last_update: events[0]?.time || null,
    // Once delivered, the delivery day is history, not an estimate.
    ...(status === 'delivered' ? { expected_delivery: null } : estimate(payload.deliveryDay)),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(weight !== null ? { weight_kg: weight } : {}),
    ...(dimensions ? { dimensions_text: dimensions } : {}),
    ...destination(payload.deliveryAddress),
    ...(shipment && pieces.length ? { shipment_number: shipment, piece_numbers: pieces } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...recipient(payload, point !== undefined),
    ...(signer ? { signed_by: signer } : {}),
    ...(note ? { delivery_note: note } : {}),
    events,
  };
}

export class PlanzerTracker {
  private readonly fetcher: typeof fetch | undefined;
  private readonly timeoutMs: number;
  private readonly userAgent: string;

  constructor(options: { fetcher?: typeof fetch; timeoutMs?: number; userAgent?: string } = {}) {
    this.fetcher = options.fetcher;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.userAgent = userAgentOf(options.userAgent);
  }

  /** `trackingUrl`: the link in Planzer's message, whose token shows the recipient or the shop. */
  async fetch(trackingNumber: string, context: TrackingContext = {}, trackingUrl?: string): Promise<CarrierResult> {
    const shipmentNumber = planzerShipmentNumber(trackingNumber);
    let link: PlanzerDeliveryLink | undefined;
    try {
      link = trackingUrl ? readPlanzerDeliveryUrl(trackingUrl, trackingNumber) : undefined;
    } catch (error) {
      if (error instanceof TypeError) throw new InvalidInputError(PROVIDER, error.message, { cause: error });
      throw error;
    }
    // The default budget covers each request, the longest retry pause and the one replay.
    const budget = lookupBudget(context, (link ? 2 : 1) * (2 * this.timeoutMs + MAX_RETRY_PAUSE_MS));
    if (link) {
      try {
        return parsePlanzerTrackingResponse(await this.read(link.shipment, budget, link.token), shipmentNumber);
      } catch (error) {
        // The link's shipment is gone or holds other parcels: the parcel's own number is asked, without the link.
        if (link.shipment === shipmentNumber || !(error instanceof NotFoundError || error instanceof SchemaError)) throw error;
      }
    }
    return parsePlanzerTrackingResponse(await this.read(shipmentNumber, budget), shipmentNumber);
  }

  private async read(shipmentNumber: string, budget: ReturnType<typeof lookupBudget>, token?: string): Promise<unknown> {
    const { response, bytes } = await fetchBounded(
      `${SHIPMENTS_URL}/${encodeURIComponent(shipmentNumber)}/Pak`,
      {
        signal: budget.signal,
        headers: { ...BASE_HEADERS, ...(token ? { Authorization: `Bearer ${token}` } : {}), 'User-Agent': this.userAgent },
      },
      {
        provider: UPSTREAM,
        timeoutMs: Math.min(this.timeoutMs, budget.remainingMs()),
        // One replay after a transport failure, HTTP 502/503/504, or a 429
        // with a short Retry-After; parsing and validation are never retried.
        retryTransient: true,
        deadline: budget.deadline,
        allowHttpStatuses: [404],
        fetcher: this.fetcher,
      },
    );
    if (response.status === 404) throw notFoundAnswer(response, bytes);
    return parseJsonBytes(bytes, UPSTREAM);
  }
}

/** Kept for the host's legacy dispatch chain until it is deleted. */
export async function fetchPlanzer(trackingNumber: string, context: TrackingContext = {}): Promise<CarrierResult> {
  return new PlanzerTracker().fetch(trackingNumber, context);
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new PlanzerTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  const shared = new PlanzerSharedTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return {
    id: 'planzer',
    // The capability URL decides the route, not a fallback tier: a shared
    // shipment's page, or the API with the token of Planzer's own message.
    steps: ['direct'],
    track: (input, context) => (input.trackingUrl && !isPlanzerDeliveryUrl(input.trackingUrl)
      ? shared.fetch(input.number, input.trackingUrl, context)
      : tracker.fetch(input.number, context, input.trackingUrl ?? undefined)),
    recognize: async (number, context) => {
      // The API never holds a shared shipment, so its not-found would say nothing.
      if (isPlanzerSharedTrackingNumber(number)) {
        throw new InputRequiredError(PROVIDER, 'trackingUrl', 'Planzer shows a shared shipment only through its link');
      }
      return recognizeFromLookup(() => tracker.fetch(number, context));
    },
  };
};
