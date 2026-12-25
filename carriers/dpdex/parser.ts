import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { RTB56_MAX_BYTES, rtb56Clock, rtb56Entry, rtb56Scans, rtb56SignedBy, rtb56Text } from '../yypost/rtb56.js';
import { dpdexStage, isDpdexRow, statusMap } from './status.js';

export const PROVIDER = 'DpdEx';
export const CARRIER = 'dpdex';
export const DPDEX_MAX_BYTES = RTB56_MAX_BYTES;
// DPE and eleven digits.
const NUMBER = /^DPE\d{11}$/;
const ONWARD = /^[A-Z0-9]{6,40}$/;
const HOUR_MS = 60 * 60_000;
// China's hours ahead of UTC.
const CHINA_OFFSET = 8;
// How far apart the two carriers' records of one order can be.
const SAME_RECORD_MS = 60_000;

/** A DpdEx waybill, without spaces or hyphens. Anything else is not a number it issues. */
export function normalizeDpdexNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'DpdEx waybills are DPE and eleven digits');
  return number;
}

const relayed = (row: Record<string, unknown>): boolean =>
  !isDpdexRow(rtb56Text(row, 'track_code', PROVIDER), rtb56Text(row, 'track_description', PROVIDER));

/**
 * The offset of the delivering carrier's rows, '' when nothing tells it. They come on the clock of whichever feed DpdEx
 * reads them from, between UTC and China's, which the reply doesn't state: of two parcels iMile delivered in Italy the
 * same week, one had it two hours ahead of UTC and the other eight. That carrier records the order as DpdEx does (`IR`,
 * on China's clock), so the whole hours between the two records give it.
 */
function deliveringOffset(rows: readonly Record<string, unknown>[]): string {
  const at = (row: Record<string, unknown>) => Date.parse(`${rtb56Clock(row, PROVIDER).local}Z`);
  const booked = rows.find((row) => row.track_code === 'IR');
  const order = rows.filter(relayed).at(-1);
  if (!booked || !order) return '';
  const apart = at(order) - at(booked);
  const offset = CHINA_OFFSET + Math.round(apart / HOUR_MS);
  const paired = offset >= 0 && offset <= CHINA_OFFSET && Math.abs(apart - (offset - CHINA_OFFSET) * HOUR_MS) <= SAME_RECORD_MS;
  return paired ? `+0${offset}:00` : '';
}

/**
 * The reply of DpdEx's `Service.ashx` lookup on the rtb56 platform: an entry
 * per number, with the scans newest first, each a wall clock. Only the entry
 * whose `server_hawbcode` is the whole number asked is read; the merchant's
 * order reference never is. `channel_hawbcode` is the delivering carrier's
 * number, and its rows are dated by its record of the order.
 */
export function parseDpdex(payload: unknown, raw: string): CarrierResult {
  const number = normalizeDpdexNumber(raw);
  const { item, rows } = rtb56Entry(payload, number, PROVIDER);
  const offset = deliveringOffset(rows.filter(isRecord));
  const clocked = rows.map((row) => isRecord(row) ? { ...row, gmt_offset: relayed(row) ? offset : '' } : row);
  const events = rtb56Scans(clocked, PROVIDER, dpdexStage, { offsets: true, codes: true });
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  const country = countryCode(rtb56Text(item, 'destination_country', PROVIDER, 8));
  const onward = normalizeTrackingNumber(rtb56Text(item, 'channel_hawbcode', PROVIDER, 64));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(country ? { destination_country: country } : {}),
    ...rtb56SignedBy(item, events, stage),
    ...(ONWARD.test(onward) && onward !== number ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
