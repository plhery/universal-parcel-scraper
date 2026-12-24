import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { istoreIsendStage } from './status.js';

export const PROVIDER = 'iStore iSend';
/** The service the tracking page asks, for an order's warehouse dates and for its courier's scans. */
export const ISTORE_ISEND_SERVICE = 'https://istoreisend.com/wp-content/themes/Divi/ajax_file.php';
export const ISTORE_ISEND_MAX_BYTES = 1024 * 1024;

// The order's warehouse steps, in the page's words, with the field that dates each.
const STEPS = [['orderDate', 'Order Submitted'], ['whseStartDate', 'Warehouse Processing Begins'], ['whseEndDate', 'Warehouse Processing Completed']] as const;
// A collection's status names who collected the parcel after these words.
const COLLECTED = /^picked up by\b.*$/i;

/** A warehouse order number, which the page passes as `order_no`. The service also matches loosely, so a few digits are refused. */
export function normalizeIstoreIsendNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!/^\d{6,20}$/.test(number)) throw new InvalidInputError(PROVIDER, 'iStore iSend order numbers are 6 to 20 digits');
  return number;
}

function text(row: JsonObject, key: string): string {
  const value = row[key];
  if (value === null || value === undefined || value === '') return '';
  if (typeof value !== 'string' || value.length > 500) throw new SchemaError(PROVIDER, 'iStore iSend returned an invalid order field');
  return clean(value);
}

/** A day the service writes as dd/mm/yyyy. */
function day(value: string): string {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  const date = match && calendarDay(Number(match[3]), Number(match[2]), Number(match[1]));
  if (!date) throw new SchemaError(PROVIDER, 'iStore iSend returned an invalid order date');
  return date;
}

/** A courier scan's wall clock, in the shape the page's script sorts with `new Date`. */
function clock(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T]((?:[01]\d|2[0-3]):[0-5]\d)(:[0-5]\d)?$/.exec(value);
  if (!match || !calendarDay(Number(match[1]), Number(match[2]), Number(match[3]))) throw new SchemaError(PROVIDER, 'iStore iSend returned an invalid scan clock');
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}${match[5] ?? ':00'}`;
}

// A word for anyone in a name's place.
const NOBODY = /^(?:the )?(?:customer|recipient|receiver|consignee|buyer|self|courier|driver|rider|n\/?a|nil|-+)\.?$/i;

/** Whoever collected the parcel, from "PICKED UP BY A. EXAMPLE". */
function collector(wording: string): string {
  const name = COLLECTED.test(wording) ? wording.replace(/^picked up by\b[\s:.-]*/i, '') : '';
  return NOBODY.test(name) ? '' : name;
}

/** A status without the name of whoever collected the parcel. */
const withoutCollector = (wording: string): string => wording.replace(COLLECTED, 'Picked up');

/** The courier's number the order left under, when the record names one rather than a placeholder. */
export function courierNumber(record: JsonObject, number: string): string | null {
  // A record still at the warehouse gives "Warehouse Processing" in its place, and one collected there "1".
  const code = text(record, 'trackingCode').toUpperCase();
  return /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/.test(code) && code !== number ? code : null;
}

/** The order records the service lists for the number: those whose order number is the whole number asked. */
export function istoreIsendOrders(payload: unknown, raw: string): JsonObject[] {
  const number = normalizeIstoreIsendNumber(raw);
  if (!isRecord(payload) || payload.success !== true || !Array.isArray(payload.returnObject) || payload.returnObject.length > 50) {
    throw new SchemaError(PROVIDER, 'iStore iSend returned an invalid order reply');
  }
  // The page reads an empty list as an invalid order number.
  if (!payload.returnObject.length) throw new NotFoundError(PROVIDER, 'iStore iSend has no order under this number');
  const records = payload.returnObject.filter((record): record is JsonObject => isRecord(record) && record.custOrderNo === number);
  if (records.length !== payload.returnObject.length) throw new SchemaError(PROVIDER, 'iStore iSend answered with another order');
  return records;
}

function courierRows(payload: JsonObject): JsonObject[] {
  const list = payload.detailList;
  if (!isRecord(list)) throw new SchemaError(PROVIDER, 'iStore iSend returned no courier scan list');
  const rows = list.WmsTrackingDetailView;
  // The service builds this reply from an XML file, which gives a list of one row as the row itself.
  const all = rows === undefined || rows === null ? [] : Array.isArray(rows) ? rows : [rows];
  if (all.length > 500 || !all.every(isRecord)) throw new SchemaError(PROVIDER, 'iStore iSend returned invalid courier scans');
  return all;
}

/** A field the XML gives as an empty element, which reads as an empty object. */
const blank = (row: JsonObject, key: string): boolean => isRecord(row[key]) && Object.keys(row[key]).length === 0;

/**
 * The order's history: its warehouse steps, dated by day at the warehouse, then the courier's scans
 * when `tracking` holds them. `tracking` is null when the service holds no courier file for the order.
 */
export function parseIstoreIsend(orders: unknown, raw: string, tracking: unknown = null): CarrierResult {
  const number = normalizeIstoreIsendNumber(raw);
  const records = istoreIsendOrders(orders, number);
  // The page shows the first record's warehouse steps and the last record's courier, as here.
  const first = records[0]!, last = records.at(-1)!;
  const warehouse = text(first, 'warehouseDesc');
  const events: CarrierEvent[] = [];
  for (const [key, wording] of STEPS) {
    const value = text(first, key);
    if (!value) continue;
    const stage = istoreIsendStage(wording);
    events.unshift({ local_time: day(value), description: wording, ...(warehouse ? { location: warehouse } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) });
  }
  let summary: string | null = null;
  let signer = '';
  if (tracking !== null) {
    if (!isRecord(tracking)) throw new SchemaError(PROVIDER, 'iStore iSend returned an invalid courier reply');
    const status = tracking.deliveryStatus;
    if (status !== undefined && status !== null && typeof status !== 'string' && !blank(tracking, 'deliveryStatus')) {
      throw new SchemaError(PROVIDER, 'iStore iSend returned an invalid delivery status');
    }
    summary = typeof status === 'string' && status.trim() ? withoutCollector(clean(status)) : null;
    signer = typeof status === 'string' ? collector(clean(status)) : '';
    const scans: CarrierEvent[] = [];
    for (const row of courierRows(tracking)) {
      // The page skips a row without a date and the service's "Not Exist!" placeholder.
      if (blank(row, 'detailDate') || blank(row, 'detailDesc')) continue;
      const date = text(row, 'detailDate'), wording = text(row, 'detailDesc');
      if (!date || !wording || wording === 'Not Exist!') continue;
      signer ||= collector(wording);
      const description = withoutCollector(wording), stage = istoreIsendStage(description);
      scans.push({ local_time: clock(date), description, ...(stage ? { stage, stage_source: 'carrier_map' } : {}) });
    }
    scans.sort((a, b) => b.local_time!.localeCompare(a.local_time!));
    // The page lists a repeated wording once, at its newest clock.
    events.unshift(...scans.filter((scan, index) => scan.description !== scans[index - 1]?.description));
  }
  if (!events.length) throw new SchemaError(PROVIDER, 'iStore iSend returned an order without dates');
  const newest = events[0]!;
  const stage = (summary ? istoreIsendStage(summary) : undefined) ?? newest.stage as ReturnType<typeof istoreIsendStage>;
  const courier = courierNumber(last, number);
  const shop = text(first, 'storageClientDesc');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: summary ?? newest.description ?? null, last_update: null, last_update_local: newest.local_time,
    expected_delivery: null, ...(courier ? { delivery_tracking_number: courier } : {}),
    ...(signer && stage === 'delivered' ? { signed_by: signer } : {}), ...(shop ? { sender_name: shop } : {}),
    ...(events.length > 100 ? { history_truncated: true } : {}), events: events.slice(0, 100),
  };
}
