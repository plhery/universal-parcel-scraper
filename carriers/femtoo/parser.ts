import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap } from './status.js';

export const CARRIER = 'femtoo';
export const PROVIDER = 'Femtoo';
export const FEMTOO_MAX_BYTES = 512 * 1024;

const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,40}$/;
// "2026-05-30 01:46:17", with slashes or a "T", seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const MAX_ROWS = 300;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: string) => value.padStart(2, '0');

/** A Femtoo order number, upper case and without spaces or hyphens. */
export function normalizeFemtooNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} order numbers are 5 to 40 letters and digits`);
  return number;
}

function wallClock(value: unknown): string {
  const parts = CLOCK.exec(text(value, 30));
  const day = parts && Number(parts[1]) > 2000 ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
  if (!parts || !day || Number(parts[4]) > 23 || Number(parts[5]) > 59 || Number(parts[6] ?? 0) > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  }
  return `${day}T${pad(parts[4]!)}:${parts[5]}:${parts[6] ?? '00'}`;
}

/**
 * A `logistics/list` reply. `code` 200 with an empty `data` is the page's "未查询到数据" (no data found); otherwise
 * `data` lists the orders found, each with its number in `preBillCode`, its status text in `statusMsg` and its rows
 * in `traces`. Rows keep their wall clocks, newest first.
 */
export function parseFemtoo(payload: unknown, raw: string): CarrierResult {
  const number = normalizeFemtooNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 200) throw new SchemaError(CARRIER, `${PROVIDER} refused the lookup`);
  const orders = payload.data ?? [];
  if (!Array.isArray(orders) || orders.length > 50 || !orders.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid orders`);
  if (!orders.length) throw new NotFoundError(CARRIER, `${PROVIDER} has no order under this number`);
  // Only the order whose number is the one asked is read.
  const order = orders.find((item) => normalizeTrackingNumber(text(item.preBillCode, 80)) === number);
  if (!order) throw new IndeterminateError(CARRIER, `${PROVIDER} answered without the number asked`);

  const rows = order.traces ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = rows
    .map((row, index) => ({ index, description: text(row.description, 400), location: text(row.location, 120),
      local: text(row.time, 30) ? wallClock(row.time) : '' }))
    .filter((row) => row.local && row.description)
    .filter((row) => {
      const key = `${row.local}|${row.location}|${row.description}`;
      return !seen.has(key) && Boolean(seen.add(key));
    })
    .sort((a, b) => b.local.localeCompare(a.local) || a.index - b.index)
    .map(({ local, description, location }) => {
      const worded = classifyWording(description, 'in_transit');
      return { local_time: local, description, ...(location ? { location } : {}),
        ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) };
    });
  if (!events.length) throw new NoHistoryError(CARRIER);

  // The order's status text is the tracker's reading of the whole parcel; when the wording rules cannot read it the
  // newest staged row leads.
  const statusText = text(order.statusMsg, 120);
  const summary = statusText ? classifyWording(statusText, 'in_transit') : undefined;
  const fromSummary = summary && summary.source !== 'none' ? summary : undefined;
  const lead = fromSummary ? undefined : leadingScan(events, statusMap);
  const stage = (fromSummary?.stage ?? lead?.stage) as Stage | undefined;
  const latest = events[0]!;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: fromSummary ? fromSummary.source : lead!.stage_source } : {}),
    last_status_text: statusText || latest.description || null,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
