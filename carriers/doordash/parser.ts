import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { doorDashCodeStage, doorDashGoesBack } from './status.js';

export const PROVIDER = 'DoorDash';
export const CARRIER = 'doordash';
// The order page is about 1.7 MB, nearly all of it the site's own scripts and strings.
export const DOORDASH_MAX_BYTES = 4 * 1024 * 1024;

// "DDNAP5V14ZOD5L6JA": DD and fifteen letters and digits, the DashLink tracking number DoorDash's
// developer documentation shows. The page also opens a merchant's own Drive delivery id, which can be
// anything; only DashLink's shape is taken.
const NUMBER = /^DD[A-Z0-9]{15}$/;
// The page's server data, which Next.js streams into the page as script calls.
const FLIGHT = /<script>self\.__next_f\.push\((\[[\s\S]*?\])\)<\/script>/g;
const CODE = /^[a-z][a-z_]{1,60}$/;
// "Doral, FL": a timeline subheader that names a town and its state.
const PLACE = /^[A-Za-z][A-Za-z .'-]{1,40}, [A-Z]{2}$/;
const MAX_CHUNKS = 400;
const MAX_SCANS = 200;
const DATE_PREFIX = '$D';

/** A DashLink tracking number, as the order page's address takes it. */
export function normalizeDoorDashNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'DoorDash DashLink tracking numbers are DD and fifteen letters and digits');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** The JSON records of the page's server data; rows of another kind, such as text, are passed over. */
function recordsOf(html: string): unknown[] {
  const chunks: string[] = [];
  for (const match of html.matchAll(FLIGHT)) {
    let value: unknown;
    try { value = JSON.parse(match[1]!); } catch (error) { throw new SchemaError(PROVIDER, 'DoorDash returned invalid server data', { cause: error }); }
    if (Array.isArray(value) && value[0] === 1 && typeof value[1] === 'string') chunks.push(value[1]);
    if (chunks.length > MAX_CHUNKS) invalid('DoorDash returned too much server data');
  }
  const records: unknown[] = [];
  for (const line of chunks.join('').split('\n')) {
    const model = /^[0-9a-f]+:([[{].*)$/.exec(line);
    if (!model) continue;
    try { records.push(JSON.parse(model[1]!) as unknown); } catch { /* A row this page does not need. */ }
  }
  return records;
}

interface Page {
  /** The numbers the order tracker's props were rendered for, and whether each had an order. */
  trackers: { number: string; order: boolean }[];
  /** The order status queries the server answered, by the number each asked. */
  queries: { number: string; data: unknown }[];
}

/** The order tracker's props and the server's order status answers, wherever the page nests them. */
function pageOf(html: string): Page {
  const page: Page = { trackers: [], queries: [] };
  const seen = new Set<unknown>();
  const visit = (node: unknown, depth: number): void => {
    if (depth > 200 || node === null || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    const record = node as Record<string, unknown>;
    // The page's order tracker: {"trackingNumber": "<number>", "orderTracker": "$52" or null, ...}.
    if (typeof record.trackingNumber === 'string' && 'orderTracker' in record) {
      page.trackers.push({ number: record.trackingNumber, order: record.orderTracker !== null && record.orderTracker !== '$undefined' });
    }
    // React Query's state for the order status, which the server fetched: {"queryKey": ["getOrderStatus", "<number>"], "state": {"data": ...}}.
    const key = record.queryKey;
    if (Array.isArray(key) && key[0] === 'getOrderStatus' && typeof key[1] === 'string' && isRecord(record.state)) {
      page.queries.push({ number: key[1], data: record.state.data });
    }
    for (const value of Object.values(record)) visit(value, depth + 1);
  };
  for (const record of recordsOf(html)) visit(record, 0);
  return page;
}

/** A string the page sends, without the `$undefined` it writes for a missing value. */
function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string' || value === '$undefined') return undefined;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

/** An instant the page sends, as an ISO string with its offset or as React's `$D` date. */
function instant(value: unknown): { iso: string; timestamp: number } | null {
  if (typeof value !== 'string') return null;
  return explicitOffsetTime(value.startsWith(DATE_PREFIX) ? value.slice(DATE_PREFIX.length) : value);
}

/** The recipient's street, then their town, state and ZIP code. */
function addressOf(value: unknown): string {
  if (!isRecord(value)) return '';
  const region = [text(value.state, 40), text(value.zipcode, 16)].filter(Boolean).join(' ');
  return [text(value.street, 160), [text(value.city, 80), region].filter(Boolean).join(', ')].filter(Boolean).join('\n');
}

/** DoorDash's own timeline, when the page gives one: each step's instant and header, newest first. */
function timelineOf(details: unknown): (CarrierEvent & { time: string })[] {
  if (!isRecord(details) || !Array.isArray(details.timelineEvents)) return [];
  if (details.timelineEvents.length > MAX_SCANS) invalid('DoorDash returned too many timeline steps');
  const scans = details.timelineEvents.flatMap((step, index) => {
    if (!isRecord(step)) return [];
    const time = instant(step.timestamp);
    const description = text(step.header, 200);
    if (!time || !description) return [];
    const subheader = text(step.subheader, 80);
    return [{ index, timestamp: time.timestamp, event: {
      time: time.iso, description, ...(subheader && PLACE.test(subheader) ? { location: subheader } : {}),
    } }];
  });
  return scans.sort((a, b) => b.timestamp - a.timestamp || b.index - a.index).map(({ event }) => event);
}

/**
 * Reads DoorDash's order page for one DashLink tracking number. The server renders the order's
 * current status into the page: DoorDash's status code, its wording, when the status changed and
 * the delivery estimate. It names the number in the order tracker's props and in the query it
 * asked; an unknown number gets the tracker without an order and no status.
 */
export function parseDoorDash(html: string, raw: string): CarrierResult {
  const number = normalizeDoorDashNumber(raw);
  const page = pageOf(html);
  if (!page.trackers.length) return invalid('DoorDash returned a page without its order tracker');
  if (!page.trackers.every((tracker) => normalizeTrackingNumber(tracker.number) === number)
    || !page.queries.every((query) => normalizeTrackingNumber(query.number) === number)) {
    throw new IndeterminateError(PROVIDER, 'DoorDash answered about another number');
  }
  if (!page.queries.length) {
    if (page.trackers.some((tracker) => tracker.order)) return invalid('DoorDash returned an order without its status');
    throw new NotFoundError(PROVIDER, 'DoorDash has no delivery under this tracking number');
  }
  if (page.queries.length > 1) return invalid('DoorDash returned more than one order status');
  const data = page.queries[0]!.data;
  if (!isRecord(data) || !isRecord(data.getOrderStatusResponse)) return invalid('DoorDash returned an order status without its answer');
  const reference = text(data.driveExternalOrderReference, 64);
  if (reference && normalizeTrackingNumber(reference) !== number) throw new IndeterminateError(PROVIDER, 'DoorDash showed another delivery');
  const orders = data.getOrderStatusResponse.merchantOrderStatus;
  if (!Array.isArray(orders) || orders.length !== 1 || !isRecord(orders[0])) return invalid('DoorDash returned an order status without one order');
  const order = orders[0];
  const details = isRecord(order.orderDetails) ? order.orderDetails : {};
  const code = text(details.orderStatus, 64);
  if (!code || !CODE.test(code)) return invalid('DoorDash returned an order without a status code');
  const strings = isRecord(order.translatedStrings) ? order.translatedStrings : {};
  const changed = instant(details.orderStatusLastUpdated);
  const stage: Stage | undefined = doorDashCodeStage(code);
  const eta = isRecord(order.etaDetails) ? order.etaDetails : {};
  const delivered = stage === 'delivered' ? instant(eta.actualDeliveryTime) ?? changed : null;
  // The latest end of the window it gives, or its single estimate.
  const expected = stage === 'delivered' ? null : instant(eta.maxEstimatedDeliveryTime) ?? instant(eta.estimatedDeliveryTime);
  const merchant = isRecord(order.merchantDetails) ? order.merchantDetails : {};
  const sender = text(merchant.businessName, 80) ?? text(merchant.name, 80);
  const consumer = isRecord(order.consumerDetails) ? order.consumerDetails : {};
  const recipient = text(consumer.name, 120);
  const address = addressOf(consumer.address);
  const events = timelineOf(data.timelineDetails);
  // The Dasher is named by a first name and an initial while they bring the parcel; their position is left out.
  const dasher = stage === 'out_for_delivery' && isRecord(order.dasherDetails) ? order.dasherDetails : {};
  const first = text(dasher.firstName, 60);
  const courier = first ? [first, text(dasher.lastInitial, 4)].filter(Boolean).join(' ') : '';
  const opens = expected ? instant(eta.minEstimatedDeliveryTime) : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: code,
    ...(doorDashGoesBack(code) ? { return_state: 'under_way' as const } : {}),
    last_status_text: text(strings.title, 200) ?? code,
    last_update: changed?.iso ?? events[0]?.time ?? null,
    expected_delivery: expected?.iso ?? null,
    ...(opens && opens.timestamp < expected!.timestamp ? { expected_delivery_from: opens.iso } : {}),
    ...(delivered ? { delivered_at: delivered.iso } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(courier ? { courier_name: courier } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
