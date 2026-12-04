/**
 * The reply of `/api/site` on www.fba11.com, which YDKJ's home page posts its tracking box to. A box it holds comes
 * back as `{code: 1, msg: {data: {status, parcel_number, tracking_number, traces}}}`, whose rows are `{info, time}`;
 * a number it does not hold as `{code: 0, msg: {data: "找不到箱子：<number>"}}` ("box not found").
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { YDKJ_MAP, ydkjStage } from './status.js';

export const PROVIDER = 'YDKJ';
export const CARRIER = 'ydkj';
// One box's reply is a few kilobytes.
export const YDKJ_MAX_BYTES = 512 * 1024;
// The box asks for a waybill or box number. Taken here as one number of six to forty letters and digits with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/;
const MAX_ROWS = 300;
const NOT_FOUND = '找不到箱子：';

/** A number YDKJ's lookup can be asked for, upper case and without spaces or hyphens. */
export function normalizeYdkjNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'YDKJ numbers are six to forty letters and digits');
  return number;
}

function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `YDKJ returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** A row's wall clock to the second. The lookup writes no zone. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const local = match ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : '';
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00:00 over, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'YDKJ returned an invalid row time');
  }
  return local;
}

const same = (value: string, number: string) => Boolean(value) && normalizeTrackingNumber(value) === number;

/**
 * The reply for one number. `code` 0 whose message is "box not found" for the whole number asked is the only
 * not-found. The lookup also answers part of a number with a box that holds it, so a box is read only when its
 * `parcel_number` or `tracking_number` is the whole number asked. Rows keep their wall clocks, newest first; the
 * box's `status`, or else the newest row the shared wording rules read, stages the parcel.
 */
export function parseYdkj(payload: unknown, raw: string): CarrierResult {
  const number = normalizeYdkjNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number' || !isRecord(payload.msg)) {
    throw new SchemaError(PROVIDER, 'YDKJ returned an invalid reply');
  }
  const answer = payload.msg.data;
  if (payload.code !== 1) {
    if (typeof answer === 'string' && answer.startsWith(NOT_FOUND)
      && normalizeTrackingNumber(answer.slice(NOT_FOUND.length)) === number) {
      throw new NotFoundError(PROVIDER, 'YDKJ has no box under this number');
    }
    throw new IndeterminateError(PROVIDER, 'YDKJ did not complete the lookup');
  }
  if (!isRecord(answer)) throw new SchemaError(PROVIDER, 'YDKJ returned an invalid box');
  if (!same(text(answer, 'parcel_number', 80), number) && !same(text(answer, 'tracking_number', 80), number)) {
    throw new IndeterminateError(PROVIDER, 'YDKJ answered with a box that is not the number asked');
  }
  const rows = answer.traces ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'YDKJ returned invalid rows');

  const seen = new Set<string>();
  const found = rows.flatMap((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'YDKJ returned an invalid row');
    const description = text(row, 'info');
    if (!description) return [];
    const local = wallClock(text(row, 'time', 40));
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) return [];
    seen.add(key);
    const staged = ydkjStage(description);
    const event: CarrierEvent = { local_time: local, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    return [{ event, index }];
  });
  // Newest first; rows on the same clock keep the lookup's order.
  const events = found.sort((left, right) => right.event.local_time!.localeCompare(left.event.local_time!) || left.index - right.index)
    .map(({ event }) => event);
  if (!events.length) throw new NoHistoryError(PROVIDER, 'YDKJ lists the box without a history', { reason: 'listed' });

  const status = text(answer, 'status', 120);
  const summary = status ? ydkjStage(status) : null;
  const lead = summary ? undefined : leadingScan(events, YDKJ_MAP);
  const stage = (summary?.stage ?? lead?.stage) as Stage | undefined;
  const latest = events[0]!;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: summary ? summary.source : lead!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
