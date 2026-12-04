import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { dpsStatus, statusMap } from './status.js';

export const CARRIER = 'dps-logistics';
export const PROVIDER = 'DPS Logistics';
// One order is a few kilobytes; a short query can match dozens of other orders.
export const DPS_MAX_BYTES = 1024 * 1024;

// An order number in letters and digits with a digit; the page splits what is typed at commas.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,40}$/;
// "2026-11-02 18:36:02": a wall clock, without an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const MAX_ORDERS = 500;
const MAX_ROWS = 300;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A DPS order number, upper case and without spaces or hyphens. */
export function normalizeDpsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} order numbers are 8 to 40 letters and digits`);
  return number;
}

function wallClock(value: unknown): string {
  const parts = CLOCK.exec(text(value, 30));
  const day = parts ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
  if (!parts || !day || Number(parts[1]) < 2001) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  return `${day}T${parts[4]}:${parts[5]}:${parts[6] ?? '00'}`;
}

const country = (value: unknown): string | undefined => {
  const code = isRecord(value) ? text(value.enAbbreviation, 8).toUpperCase() : '';
  return /^[A-Z]{2}$/.test(code) ? code : undefined;
};

/**
 * The `data` of a `getLogistics` reply for one number. The lookup matches more than the order number, so the reply
 * can list other people's orders: only the entry whose `odd` is the number is read. An empty list is the system's
 * answer for a number it holds no order under; a list without that entry names other orders only and settles
 * nothing. Rows keep their wall clocks, newest first.
 */
export function parseDps(data: unknown, raw: string): CarrierResult {
  const number = normalizeDpsNumber(raw);
  if (!Array.isArray(data) || data.length > MAX_ORDERS || !data.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid orders`);
  if (!data.length) throw new NotFoundError(CARRIER, `${PROVIDER} has no order under this number`);
  const named = data.filter((entry) => normalizeTrackingNumber(text(entry.odd, 80)) === number);
  if (!named.length) throw new IndeterminateError(CARRIER, `${PROVIDER} answered with other orders only`);
  if (named.length > 1) throw new IndeterminateError(CARRIER, `${PROVIDER} lists several orders under this number`);
  const order = named[0]!;
  const rows = order.logisticsInfors ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const read = rows.map((row, index) => {
    if (!isRecord(row)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row`);
    const description = text(row.nodeDesc, 300);
    return { index, local: description ? wallClock(row.nodeTime) : '', description };
  }).filter((row) => {
    const key = `${row.local}|${row.description}`;
    return row.description && !seen.has(key) && Boolean(seen.add(key));
  }).sort((a, b) => b.local.localeCompare(a.local) || a.index - b.index);
  const events: CarrierEvent[] = read.map(({ local, description }) => {
    const worded = classifyWording(description, 'in_transit');
    return { local_time: local, description,
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
  });

  const code = text(order.status, 4);
  const summary = code ? dpsStatus(code) : undefined;
  if (code && !summary) throw new SchemaError(CARRIER, `${PROVIDER} returned an unknown order status`);
  if (!events.length && !summary) throw new NoHistoryError(CARRIER);
  // The order's status is the page's headline; the rows add the detail under it.
  const lead = leadingScan(events, statusMap);
  const stage = (summary?.stage ?? lead?.stage) as Stage | undefined;
  const destination = country(order.deliveryCountry);
  const latest = events[0];
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: summary ? 'carrier_map' : lead!.stage_source } : {}),
    ...(code ? { provider_code: code } : {}),
    last_status_text: latest?.description ?? summary?.wording ?? null,
    last_update: null,
    ...(latest ? { last_update_local: latest.local_time! } : {}),
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
