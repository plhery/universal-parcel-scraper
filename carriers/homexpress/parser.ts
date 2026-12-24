import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { newestFirst, scanRows, scanWording, summarize, textField } from '../ewe/reply.js';
import { homexpressStage } from './status.js';

export const PROVIDER = 'HOMEXPRESS';
// The tracking page sends whatever is typed. The delivery system reads a lower-case number as unknown.
const NUMBER = /^[A-Z0-9]{4,40}$/;
// The scanning site's wall clock.
const WALL_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

/** A number for HOMEXPRESS's tracker, in upper case; anything else is not one it issues. */
export function normalizeHomexpressNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'HOMEXPRESS numbers are four to forty letters and digits');
  return number;
}

/** A scan's clock. The reply names no zone and the depots are in several, so the clock stays local. */
function wallClock(value: string): string {
  // Parsing in UTC checks the calendar digits only.
  const parsed = DateTime.fromFormat(value, 'yyyy-MM-dd HH:mm:ss', { zone: 'UTC' });
  if (!WALL_TIME.test(value) || !parsed.isValid) throw new SchemaError(PROVIDER, 'HOMEXPRESS returned an invalid scan time');
  return value.replace(' ', 'T');
}

function traceEvent(row: unknown, number: string): { key: string; event: CarrierEvent; sentence: string } {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'HOMEXPRESS returned an invalid scan');
  if (typeof row.orderNo !== 'string') throw new SchemaError(PROVIDER, 'HOMEXPRESS returned a scan without its number');
  if (clean(row.orderNo, 64).toUpperCase() !== number) throw new IndeterminateError(PROVIDER, 'HOMEXPRESS answered for another shipment');
  const code = cleanScalar(row.action, 40);
  const sentence = textField(PROVIDER, row, 'routingDescription');
  const description = scanWording(sentence);
  if (!description) throw new SchemaError(PROVIDER, 'HOMEXPRESS returned a scan without wording');
  const local = wallClock(textField(PROVIDER, row, 'operatorTime', 32));
  const staged = homexpressStage(code, description);
  const event: CarrierEvent = {
    local_time: local,
    description,
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  return { key: JSON.stringify([local, code, description]), event, sentence };
}

/**
 * The reply of HOMEXPRESS's tracker. It answers a number it does not know with
 * code 404, "Order does not exist" (`订单不存在`), inside an HTTP 200 reply;
 * every scan names its number.
 */
export function parseHomexpressTrace(payload: unknown, raw: string): CarrierResult {
  const number = normalizeHomexpressNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, 'HOMEXPRESS returned an invalid envelope');
  if (payload.code === 404) throw new NotFoundError(PROVIDER);
  if (payload.code !== 200) throw new IndeterminateError(PROVIDER, 'HOMEXPRESS did not complete the lookup');
  if (!isRecord(payload.data)) throw new SchemaError(PROVIDER, 'HOMEXPRESS returned an invalid envelope');
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const sentences = new Map<CarrierEvent, string>();
  for (const row of scanRows(payload.data.orderRoutes, PROVIDER)) {
    const scan = traceEvent(row, number);
    if (seen.has(scan.key)) continue;
    seen.add(scan.key);
    events.push(scan.event);
    sentences.set(scan.event, scan.sentence);
  }
  return summarize(newestFirst(events, (event) => DateTime.fromISO(event.local_time as string, { zone: 'UTC' }).toMillis()), PROVIDER, sentences);
}
