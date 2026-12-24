import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap } from './status.js';

export const CARRIER = 'equator-intl';
export const PROVIDER = 'Equator International';
export const EQUATOR_MAX_BYTES = 1024 * 1024;

// The system's waybills are letters and digits; it refuses fewer than five characters.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,40}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
// The booking row names the waybill: "订单号：<number>".
const BOOKED = /订单号\s*[:：]\s*([A-Z0-9-]{3,40})/i;
// The system's answer for a number it holds no order under.
const NOT_FOUND = '当前订单不存在';
const MAX_ROWS = 300;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An Equator waybill number, upper case and without spaces or hyphens. */
export function normalizeEquatorNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} waybill numbers are 5 to 40 letters and digits`);
  return number;
}

// "2026-11-10" and "14:20:00"; a midnight clock is the page's mark for a day without a time.
function wallClock(date: unknown, time: unknown): string {
  const day = DAY.exec(text(date, 12));
  const valid = day && Number(day[1]) > 2000 ? calendarDay(Number(day[1]), Number(day[2]), Number(day[3])) : null;
  if (!valid) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row date`);
  const clock = text(time, 10);
  if (!clock || clock === '00:00:00') return valid;
  const parts = CLOCK.exec(clock);
  if (!parts) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  return `${valid}T${parts[1]}:${parts[2]}:${parts[3] ?? '00'}`;
}

/** The waybill numbers the reply names: the order's own fields and the booking row. */
function namedNumbers(payload: Record<string, unknown>, rows: readonly Record<string, unknown>[]): Set<string> {
  const named = new Set<string>();
  const order = isRecord(payload.ddInfo) ? payload.ddInfo : {};
  for (const value of [order.waybill_num, order.tran_number]) {
    const number = normalizeTrackingNumber(text(value, 60));
    if (number) named.add(number);
  }
  for (const row of rows) {
    const booked = BOOKED.exec(text(row.msgCn, 120));
    if (booked) named.add(normalizeTrackingNumber(booked[1]!));
  }
  return named;
}

/**
 * A `newTrackLocusinfo` reply for one number. The lookup matches more than the waybill number, so the reply must
 * name the number asked: in the order's fields or in the booking row. Rows without a date are steps not yet
 * reached and are left out, as is an estimate; the rest keep their wall clocks, newest first. The order names the
 * line the goods travel on, which the page shows as the service.
 */
export function parseEquator(payload: unknown, raw: string): CarrierResult {
  const number = normalizeEquatorNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code === 201 && text(payload.msg, 80) === NOT_FOUND) throw new NotFoundError(CARRIER, `${PROVIDER} has no order under this number`);
  if (payload.code !== 200) throw new SchemaError(CARRIER, `${PROVIDER} refused the lookup`);
  const rows = payload.data;
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);
  const named = namedNumbers(payload, rows);
  if (!named.has(number)) throw new IndeterminateError(CARRIER, named.size ? `${PROVIDER} answered with another waybill` : `${PROVIDER} answered without naming the waybill`);

  const seen = new Set<string>();
  const read = rows.map((row, index) => ({ row, index, description: text(row.msgCn, 300) || text(row.msgEn, 300) }))
    .filter(({ row, description }) => text(row.date, 12) && description && !description.startsWith('预计'))
    .map(({ row, index, description }) => ({ index, description, english: text(row.msgEn, 300), code: text(row.code, 40),
      local: wallClock(row.date, row.time) }))
    .filter((row) => {
      const key = `${row.local}|${row.code}|${row.description}`;
      return !seen.has(key) && Boolean(seen.add(key));
    })
    .sort((a, b) => b.local.localeCompare(a.local) || b.index - a.index);
  const events: CarrierEvent[] = read.map(({ local, description, english, code }) => {
    const mapped = statusMap.stage(code || null, description);
    // Each row has an English text beside the Chinese one; it is read when the Chinese one says nothing to the rules.
    const worded = mapped ? undefined : [description, english].filter(Boolean).map((wording) => classifyWording(wording, 'in_transit'))
      .find((reading) => reading.source !== 'none');
    const stage = mapped ? { stage: mapped, stage_source: 'carrier_map' }
      : worded ? { stage: worded.stage, stage_source: worded.source } : {};
    return { local_time: local, description, ...(code ? { provider_code: code } : {}), ...stage };
  });
  if (!events.length) throw new NoHistoryError(CARRIER);

  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const latest = events[0]!;
  const service = isRecord(payload.ddInfo) ? text(payload.ddInfo.channel_type, 80) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source } : {}),
    ...(latest.provider_code ? { provider_code: latest.provider_code } : {}),
    last_status_text: latest.description ?? null,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    events,
  };
}
