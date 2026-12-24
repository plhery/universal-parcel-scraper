/**
 * Khazenly's tracking page, track.khazenly.com. The page asks
 * `tracking-api.khazenly.com/api/v1/tracking/?referenceNumber=<number>`, which answers HTTP 200 with
 * `{data: {order, timeline, showSupportButton, showCourierDetails}}`. The page heads the order with its number
 * (`order.Name`), the shop and the shop's order number, and lists `timeline` newest first: each row's status
 * (`Order_Status__c`), shown as "Order In Progress" when it is "Contact Success Manager", and its instant
 * (`Order_Status_Date__c`). It shows the courier's name and phone when `showCourierDetails` is set. A number Khazenly
 * does not hold gets HTTP 500 with the JSON string "Request failed with status code 404", and one it cannot read
 * "Invalid reference number". The shop, its order number, the courier and the rows' notes (`Note__c`), which the page
 * does not show, are not read.
 */
import { IndeterminateError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { normalizeKhazenlyNumber } from './number.js';

export { normalizeKhazenlyNumber };

export const PROVIDER = 'Khazenly';
export const KHAZENLY_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The service's answers, as JSON strings, for a number it does not hold and one it cannot read.
const REFUSALS = new Set(['Request failed with status code 404', 'Invalid reference number']);
// The status the page shows in place of "Contact Success Manager".
const IN_PROGRESS = 'Order In Progress';

// The statuses the page translates, by the stage each gives (statuses.json). Those it gives none move nothing.
const STAGES: ReadonlyMap<string, Stage | null> = new Map(Object.entries({
  'New Order': 'registered', 'Order Confirmed by Shipper': 'registered', 'Order Being Prepared': 'registered',
  'Order Ready': 'registered', 'Order Ready - Payment Pending': 'registered',
  'Order Collected from Shipper': 'accepted', 'Picked By Merchant': 'accepted',
  'Order Collected from Fulfilment Center': 'in_transit', 'Order In-transit to Sorting Center': 'in_transit',
  'Order Reached Sorting Center': 'in_transit', 'Order In-transit to Delivery Hub': 'in_transit',
  'Order Ready for Final Dispatch': 'in_transit', 'Out for Delivery': 'out_for_delivery', 'Order Delivered': 'delivered',
  'Order Delivery Failed': 'failed_attempt', 'Order Rescheduled': null, 'Order On Hold': 'exception', [IN_PROGRESS]: null,
  'New Return': 'registered', 'Ready for Pickup': 'registered', 'Out for Pickup': 'registered', 'Return Picked Up': 'accepted',
  'Return Failed': 'failed_attempt', 'In-transit to Fulfilment Center': 'in_transit', 'Return Reached Fulfilment Center': 'returned',
  'Return Receiving In Progress': 'returned', 'Return Completed': 'returned', 'Returned to Fulfilment Center': 'returned',
  'Returned to Warehouse': 'returned', 'Returned to Shipper': 'returned', 'Order Returned to Shipper': 'returned',
  'Cancelled': 'exception', 'Deleted': 'exception', 'Voided': 'exception', 'Damaged': 'exception', 'Lost': 'exception',
  'Delete Requested': null, 'In Progress': null, 'New Refund Request': null, 'Request Initiated': null, 'Refund Complete': null,
  'New Cash Collection': null, 'Out for Cash Collection': null, 'Cash Collected': null, 'Cash Collection Failed': null,
} satisfies Record<string, Stage | null>).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));

/** The stage the page's status gives, null for one that moves nothing, undefined for one it does not list. */
export function khazenlyStage(wording: string): Stage | null | undefined {
  return STAGES.get(normalizeStatusWording(wording));
}

const STATUS_MAP: CarrierStatusMap = {
  stage: (_code, wording) => STAGES.get(wording) ?? undefined,
  gaps: [...STAGES].filter(([, stage]) => stage === null).map(([wording]) => ({ wording,
    note: 'A step of the order, a refund or a cash collection that moves no parcel: it keeps the stage of the row before it.' })),
};

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** The service's HTTP 500 answer: not found when it says it holds no such number, else a failure. */
export function khazenlyRefusal(body: string): NotFoundError | TransportError {
  let said: unknown;
  try {
    said = JSON.parse(body);
  } catch {
    said = undefined;
  }
  if (typeof said === 'string' && REFUSALS.has(said.trim())) return new NotFoundError(PROVIDER, `${PROVIDER} has no order under this number`);
  return new TransportError(PROVIDER, `${PROVIDER} tracking lookup failed`, { status: 500 });
}

/** The service's HTTP 200 answer for one number: the order's rows newest first. */
export function parseKhazenlyReply(body: string, raw: string): CarrierResult {
  const number = normalizeKhazenlyNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !isRecord(reply.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const { order, timeline } = reply.data;
  if (order !== undefined && order !== null && !isRecord(order)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid order`);
  // The page heads the order with its number, which must be the number asked.
  const named = isRecord(order) ? text(order.Name, 64).toUpperCase() : '';
  if (named && named !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  if (!Array.isArray(timeline) || timeline.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; at: number; index: number }[] = [];
  for (const row of timeline as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const status = text(row.Order_Status__c, 120);
    // A row without a status or a clock is one the page cannot place either.
    if (!status || !text(row.Order_Status_Date__c, 64)) continue;
    const parsed = explicitOffsetTime(row.Order_Status_Date__c);
    if (!parsed) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const description = status === 'Contact Success Manager' ? IN_PROGRESS : status;
    const key = JSON.stringify([parsed.iso, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = khazenlyStage(description);
    const worded = mapped === undefined ? classifyWording(description, 'in_transit') : undefined;
    const staged = mapped ? { stage: mapped, stage_source: 'carrier_map' }
      : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {};
    kept.push({ at: parsed.timestamp, index: kept.length, event: { time: parsed.iso, description, ...staged } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first, as the page lists them; rows of one instant keep the reply's order.
  kept.sort((a, b) => b.at - a.at || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  // A return goes to the shop: its sender is the customer.
  const account = isRecord(order) && isRecord(order.Account__r) ? order.Account__r : {};
  const shop = events.some((event) => /\breturn/i.test(event.description!)) ? '' : text(account.Account_Business_Name__c, 120);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    ...(shop ? { sender_name: shop } : {}),
    events,
  };
}
