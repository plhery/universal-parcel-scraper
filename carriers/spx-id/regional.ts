/**
 * The order lookup SPX's trackers in Indonesia, Malaysia, Singapore, Thailand
 * and Vietnam make, the same one the Brazilian tracker makes. Each network
 * passes its host, language, number layouts and status map; `spx-my`, `spx-sg`,
 * `spx-th` and `spx-vn` share this module with `spx-id`.
 */
import { DateTime } from 'luxon';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { carrierTimezone } from '../../core/catalog/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import { eventPoint, type CarrierEvent, type CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { epochSecondsTime } from '../../core/time/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import type { CarrierId } from '../../generated/catalog.js';
import { isSpxHiddenMilestone, markSpxReturn, type SpxStatusMap } from './codes.js';

export interface SpxNetwork {
  readonly id: CarrierId;
  readonly provider: string;
  /** The tracker's host. */
  readonly origin: string;
  /** The tracker's own language code for the country. */
  readonly language: string;
  /** SPX's own numbers: SPX, the country and twelve characters. */
  readonly spx: RegExp;
  /** Shopee's logistics numbers in the country, which a marketplace parcel's SPX number resolves to. */
  readonly sls: RegExp;
  readonly statuses: SpxStatusMap;
}

// A long cross-border history is under a hundred kilobytes.
const MAX_BYTES = 1_000_000;
const REDIRECTS = [301, 302, 303, 307, 308];
// The order index's own count of parcels under the number: none.
const UNKNOWN = /GetLogisticOrderIndexMap[\s\S]*\bfind \[0\]/;
// A parcel the index knows whose scans the lookup no longer holds.
const EMPTY = /GetRecords\(\)\)\s*==\s*0/;
const CODE = /^[A-Z0-9_]{1,16}$/;
const MAX_ROWS = 1000;
const MAX_EVENTS = 100;
// Scans at SPX's warehouses, forwarders, ports, hubs and sorting centres, on
// the way out and back, whose coordinates are the facility's. Those of a pickup,
// a drop-off or a delivery are a person's, and are not read.
const FACILITY = /^F(?:[2-5]\d\d|67\d|680)$/;
// The end of a line haul names the place it left, so it keeps none.
const LINE_HAUL_END = 'F580';
// Who took the parcel: the clause the Indonesian delivery line ends with, its
// English form, or the bracketed name the trackers' other wordings put after it.
const RECEIVER = /\b(?:diterima oleh|received by|signed by)\b\s*:?\s*([^\r\n]+?)[\s.]*$/i;
const NAMED = /\bdelivered\s*\[([^\]]*)\]/i;
const FAILED = 'F650';
// A delivery round, its failed try and its delivery: the rows whose operator is the courier.
const ROUND: ReadonlySet<unknown> = new Set(['F600', FAILED, 'F980']);
// The parcel waits at a pickup point: the row names the point and its address, and the line the
// buyer reads ends with the code that releases the parcel, "[PIN Pengambilan 012345]".
const COLLECTION = 'F601';
const COLLECTION_CODE = /\[PIN\b[^\]\d]*(\d{4,8})\]/i;

/** The lookup address of a network's tracker. */
export function spxOrderApi(network: SpxNetwork): string {
  return `${network.origin}/shipment/order/open/order/get_order_info`;
}

/** A number of the network's own layouts; anything else is not one its tracker looks up. */
export function normalizeSpxNumber(network: SpxNetwork, raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!network.spx.test(number) && !network.sls.test(number)) {
    throw new InvalidInputError(network.provider, `${network.provider} looks up its SPX numbers and Shopee's numbers for its country`);
  }
  return number;
}

/** A field that holds a name, which an empty or masked-out one does not. */
const nameOf = (value: unknown): string => {
  const name = clean(value, 120);
  return /\p{L}/u.test(name) ? name : '';
};

/** Who took the parcel, as a delivery's wording names them. */
export function spxSigner(wording: string): string {
  return nameOf(RECEIVER.exec(wording)?.[1] ?? NAMED.exec(wording)?.[1]);
}

/**
 * The courier of the newest round and their phone, which a standalone order's rows give as the `operator`. On a
 * pickup's row it is who collects from the seller, as `driver_infos` is on every row.
 */
export function spxCourier(rows: readonly unknown[]): Pick<CarrierResult, 'courier_name' | 'courier_phone'> {
  const row = rows.filter(isRecord).filter((scan) => ROUND.has(scan.tracking_code) && scan.display_flag !== 0 && nameOf(scan.operator))
    .sort((a, b) => (Number(b.actual_time) || 0) - (Number(a.actual_time) || 0))[0];
  if (!row) return {};
  const phone = clean(row.operator_phone, 40);
  return { courier_name: nameOf(row.operator), ...(/^\+?\d[\d ()-]{5,}$/.test(phone) ? { courier_phone: phone } : {}) };
}

/**
 * When a standalone order is due: `edd_info`, two instants the tracker shows as days on its
 * country's clock, one day when they fall on the same one. Zero is none, and a marketplace
 * parcel's reply has none.
 */
export function spxEstimate(carrier: CarrierId, data: Record<string, unknown>): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  const edd = isRecord(data.edd_info) ? data.edd_info : {};
  const day = (value: unknown) => typeof value === 'number' && value >= 1_000_000_000 && value < 10_000_000_000
    ? DateTime.fromSeconds(value, { zone: carrierTimezone(carrier) }).toISODate() : null;
  const from = day(edd.edd_min);
  const to = day(edd.edd_max);
  return to ? { expected_delivery: to, ...(from && from < to ? { expected_delivery_from: from } : {}) } : {};
}

/** An optional text field; anything but a string is a changed reply. */
function text(provider: string, row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(provider, `${provider} returned an invalid ${key}`);
  return value;
}

function projectRow(network: SpxNetwork, row: Record<string, unknown>): CarrierEvent | null {
  const { provider } = network;
  // The tracker leaves out the rows SPX flags hidden; its milestones among them stay.
  if (row.display_flag === 0 && !isSpxHiddenMilestone(row)) return null;
  const code = text(provider, row, 'tracking_code').trim().toUpperCase();
  if (code && !CODE.test(code)) throw new SchemaError(provider, `${provider} returned an invalid tracking code`);
  // A scan without a line of its own keeps its English tracking name.
  const wording = clean(text(provider, row, 'description'), 500) || clean(text(provider, row, 'tracking_name'), 200);
  if (!wording) throw new SchemaError(provider, `${provider} returned a scan without wording`);
  // Why a delivery round failed, when the line does not say it.
  const reason = code === FAILED ? clean(text(provider, row, 'reason_desc'), 200) : '';
  const description = reason && !wording.toLowerCase().includes(reason.toLowerCase()) ? `${wording} (${reason})` : wording;
  const clock = row.actual_time;
  const time = typeof clock === 'number' && Number.isSafeInteger(clock) && clock >= 1_000_000_000 && clock < 10_000_000_000
    ? epochSecondsTime(clock)?.iso : undefined;
  if (!time) throw new SchemaError(provider, `${provider} returned an invalid scan time`);
  const place = code !== LINE_HAUL_END && isRecord(row.current_location) ? row.current_location : null;
  const location = place ? clean(text(provider, place, 'location_name'), 120) : '';
  const point = FACILITY.test(code) && place && location ? eventPoint(place.lat, place.lng) : null;
  const staged = network.statuses.classify(code, wording);
  return {
    time, ...(location ? { location } : {}), ...(point ? { point } : {}), description,
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
}

/** What takes back a delivery scanned before it: a return, or another problem with the parcel. */
const UNDOES: ReadonlySet<string | undefined> = new Set<Stage>(['exception', 'returned']);

/**
 * The scan that sets the parcel's stage, of scans newest first: the newest that has one. A delivery stands over the
 * scans booked after it, such as the delivery hub closing the round, unless one of them undoes it.
 */
function headline(events: readonly CarrierEvent[]): CarrierEvent | undefined {
  const last = events.find((event) => event.stage === 'delivered' || UNDOES.has(event.stage));
  return last?.stage === 'delivered' ? last : events.find((event) => event.stage);
}

/** The numbers a reply names: its tracking object's, and a standalone order's own. */
function identities(provider: string, data: Record<string, unknown>, tracking: Record<string, unknown>) {
  const order = data.order_info;
  if (order !== undefined && order !== null && !isRecord(order)) throw new SchemaError(provider, `${provider} returned an invalid order`);
  const named = [tracking.sls_tn, ...(order ? [order.sls_tn, order.spx_tn] : [])]
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .map((value) => normalizeTrackingNumber(clean(value, 64)));
  return { order: Boolean(order), sls: normalizeTrackingNumber(clean(tracking.sls_tn, 64)), named };
}

/** The pickup point a parcel waits at, or was collected from, and its release code while it waits. */
function collection(provider: string, rows: readonly unknown[], events: readonly CarrierEvent[], stage: Stage | undefined) {
  const waiting = stage === 'ready_for_pickup';
  const row = rows.filter(isRecord).find((scan) => scan.tracking_code === COLLECTION);
  if (!row || (!waiting && stage !== 'delivered')) return {};
  const place = isRecord(row.current_location) ? row.current_location : {};
  // A round, or a scan at another place, before the delivery: the parcel had left the point.
  const since = events.slice(events.findIndex((event) => event.stage === stage));
  const last = since.find((event) => event.provider_code === COLLECTION || event.stage === 'out_for_delivery'
    || (event.stage === 'in_transit' && event.location && event.location !== clean(place.location_name, 120)));
  if (last?.provider_code !== COLLECTION) return {};
  const point = [clean(text(provider, place, 'location_name'), 120), clean(text(provider, place, 'full_address'), 300)].filter(Boolean).join('\n');
  const code = waiting ? COLLECTION_CODE.exec(text(provider, row, 'buyer_description'))?.[1] : undefined;
  return { ...(point ? { pickup_point: point } : {}), ...(code ? { pickup_code: code } : {}) };
}

/**
 * The reply of the tracker's `get_order_info` for one number. The order index
 * finding no parcel under one of SPX's own numbers is the page's no result.
 * A marketplace parcel is often found only by its SPX number, so the same
 * answer for a Shopee number proves nothing: inconclusive, as an empty answer
 * and not as an outage (`portal_not_found`). A marketplace reply names only
 * the parcel's Shopee number, in the country's layout, and a standalone
 * order's names the number asked.
 */
export function parseSpxOrder(network: SpxNetwork, payload: unknown, raw: string): CarrierResult {
  const { provider } = network;
  const number = normalizeSpxNumber(network, raw);
  if (!isRecord(payload) || typeof payload.retcode !== 'number') throw new SchemaError(provider, `${provider} returned an invalid envelope`);
  if (payload.retcode !== 0) {
    const message = typeof payload.message === 'string' ? payload.message : '';
    if (UNKNOWN.test(message)) {
      if (network.spx.test(number)) throw new NotFoundError(provider);
      throw new IndeterminateError(provider, `${provider} finds this Shopee number only through its SPX number`, { reason: 'portal_not_found' });
    }
    if (EMPTY.test(message)) throw new NoHistoryError(provider);
    throw new IndeterminateError(provider, `${provider} did not complete the lookup`);
  }
  if (!isRecord(payload.data)) throw new SchemaError(provider, `${provider} returned no tracking data`);
  const tracking = payload.data.sls_tracking_info;
  if (tracking === undefined || tracking === null) throw new NoHistoryError(provider);
  if (!isRecord(tracking) || typeof tracking.sls_tn !== 'string') throw new SchemaError(provider, `${provider} returned a shipment without its number`);
  const { order, sls, named } = identities(provider, payload.data, tracking);
  const bound = named.includes(number) || (!order && network.spx.test(number) && network.sls.test(sls));
  if (!bound) throw new IndeterminateError(provider, `${provider} answered for another shipment`);
  const rows = tracking.records ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(provider, `${provider} returned a shipment with invalid scans`);
  if (rows.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an oversized history`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(provider, `${provider} returned an invalid scan`);
    const event = projectRow(network, row);
    if (!event) continue;
    const key = JSON.stringify(event);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(provider);
  // Every scan is an instant; newest first by the clock, the order stays stable.
  events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  // A pickup that collected nothing after the sender dropped the parcel off leaves it there: accepted, neither a
  // registration nor a movement.
  events.forEach((event, index) => {
    if (event.provider_code === 'F001' && events.slice(index + 1).some((scan) => scan.stage === 'accepted')) Object.assign(event, { stage: 'accepted', stage_source: 'none' });
  });
  markSpxReturn(events);

  const newest = events[0]!;
  const staged = headline(events);
  const stage = staged?.stage as Stage | undefined;
  const delivered = stage === 'delivered' ? staged!.time : undefined;
  const signer = stage === 'delivered' ? spxSigner(staged!.description!) : '';
  const receiver = nameOf(tracking.receiver_name);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: (delivered && newest.stage ? staged! : newest).description!,
    last_update: newest.time!,
    ...(delivered ? { delivered_at: delivered } : {}),
    // The plan of the way out says nothing of a parcel on its way back.
    ...(delivered || staged?.provider_leg === 'return' ? {} : spxEstimate(network.id, payload.data)),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...spxCourier(rows),
    ...collection(provider, rows, events, stage),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

/** The reply as JSON; a web page in its place is a gateway's check, anything else a changed reply. */
function json(provider: string, body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    if (/^\s*</.test(body)) throw new ChallengeError(provider, `${provider} answered with a web page instead of its tracking reply`, { cause });
    throw new SchemaError(provider, `${provider} returned a reply that is not JSON`, { cause });
  }
}

export class SpxRegionalTracker {
  constructor(
    private readonly network: SpxNetwork,
    private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {},
  ) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const { network } = this;
    const number = normalizeSpxNumber(network, raw);
    const read = async (signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> => {
      const url = `${spxOrderApi(network)}?${new URLSearchParams({ spx_tn: number, language_code: network.language })}`;
      const { response, bytes } = await fetchBounded(url, { signal, headers: {
        Accept: 'application/json, text/plain, */*', 'User-Agent': userAgentOf(this.options.userAgent),
      } }, { provider: network.provider, timeoutMs: Math.max(1, Math.floor(timeoutMs)), maxBytes: MAX_BYTES,
        redirect: 'manual', fetcher: this.options.fetcher, allowHttpStatuses: [...REDIRECTS, 404, 410] });
      // The tracker reads a missing parcel from a 200 reply; a 404 or a redirect is a moved route.
      if (response.status !== 200) throw new TransportError(network.provider, `${network.provider} tracking lookup is unavailable`, { status: response.status });
      return parseSpxOrder(network, json(network.provider, decodeText(bytes)), number);
    };
    return runSteps({ carrier: network.id, budgetMs: context.budgetMs ?? 15_000, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => read(signal, remainingMs) },
    ]);
  }
}

/**
 * A network's adapter. SPX's own numbers need no recognition. A network that has it for its Shopee numbers reads one
 * as known only on the tracker's answer for it: their absence proves nothing, as a parcel from abroad is found only
 * by its SPX number.
 */
export function spxRegionalAdapter(network: SpxNetwork, options: { readonly recognizes?: boolean } = {}): AdapterFactory {
  return (environment) => {
    const tracker = new SpxRegionalTracker(network, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: network.id, recordsSteps: true, steps: ['direct'], track: (input, context) => tracker.fetch(input.number, context),
      ...(options.recognizes ? {
        recognize: (number: string, context?: TrackingContext) => recognizeFromLookup(() => tracker.fetch(number, context),
          () => accepted(() => normalizeSpxNumber(network, number)),
          // A Shopee number the index finds nothing under may be a parcel's that only its SPX number leads to.
          { inconclusive: (error) => error instanceof IndeterminateError && error.reason === 'portal_not_found' }),
      } : {}),
    };
  };
}
