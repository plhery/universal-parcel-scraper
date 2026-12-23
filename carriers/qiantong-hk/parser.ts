/**
 * Qiantong's tracking page, `chintongex.com/#/track`, asks `GET chintongex.com/api/mer/goodsInfo/trackingNumber`
 * with the numbers in `trackingNumber`. The reply is `{code, message, body}`: `body` lists one waybill per number it
 * holds, `{orderNumber, origin, destCountry, status, hkunitedflyExpressDetailTableList}`, whose rows are
 * `{statusTime, statusLocation, statusInfo}`. An empty list is a number it does not hold.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, countryCode } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { SENT_BACK, qiantongCodeStage, qiantongRowStage, qiantongStatusText, statusMap } from './status.js';

export const CARRIER = 'qiantong-hk';
export const PROVIDER = 'Qiantong Logistics';
// A waybill's reply is a few kilobytes.
export const QIANTONG_MAX_BYTES = 512 * 1024;
const MAX_WAYBILLS = 20;
const MAX_ROWS = 300;
// The page splits what is typed at spaces and commas. Taken here as one number of 5 to 40 letters, digits and hyphens.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a "T", seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T]([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\.\d{1,7})?$/;
const CODE = /^\d{1,2}$/;

const pad = (value: string) => value.padStart(2, '0');
const same = (value: unknown, number: string) => typeof value === 'string' && normalizeTrackingNumber(value) === number;

/** A Qiantong waybill number, upper case and without spaces. */
export function normalizeQiantongNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} waybill numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock. The reply writes no zone, and rows are made on both sides of the border. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(clean(value, 40));
  const date = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  if (!match || !date) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
  return `${date}T${pad(match[4]!)}:${match[5]}:${match[6] ?? '00'}`;
}

/**
 * The reply for one number. Any code but 200 is an unfinished lookup; an empty list is not found. Only the waybill
 * whose number is the one asked is read. Its status code, from the page's legend, stages the parcel; rows keep their
 * wall clock and place, newest first, staged by the shared wording rules. The destination is kept when it is a
 * country code or an English country name.
 */
export function parseQiantong(payload: unknown, raw: string): CarrierResult {
  const number = normalizeQiantongNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (payload.code !== 200) throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  const waybills = payload.body;
  if (!Array.isArray(waybills) || waybills.length > MAX_WAYBILLS || !waybills.every(isRecord)) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  }
  if (waybills.length === 0) throw new NotFoundError(CARRIER, `${PROVIDER} has no waybill under this number`);
  const waybill = waybills.find((item) => same(item.orderNumber, number));
  if (!waybill) throw new IndeterminateError(CARRIER, `${PROVIDER} answered for another number`);

  const rows = waybill.hkunitedflyExpressDetailTableList ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid waybill`);
  const code = cleanScalar(waybill.status, 4);
  if (code && !CODE.test(code)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid status`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    const local = wallClock(row.statusTime);
    const description = clean(row.statusInfo, 500);
    if (!description) continue;
    const location = clean(row.statusLocation, 200);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = qiantongRowStage(description);
    events.push({ local_time: local, description, ...(location ? { location } : {}),
      ...(worded ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  // The page shows the first row as the latest; a list that comes oldest first is turned around.
  if (events.length > 1 && events[0]!.local_time! < events.at(-1)!.local_time!) events.reverse();
  const coded = code ? qiantongCodeStage(code) : undefined;
  const lead = leadingScan(events, statusMap);
  const stage = coded ?? (lead?.stage as Stage | undefined);
  if (!events.length && !coded) throw new SchemaError(CARRIER, `${PROVIDER} returned a waybill without a status or rows`);
  const destination = countryCode(clean(waybill.destCountry, 60));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: coded ? 'carrier_map' : lead!.stage_source! } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(code === SENT_BACK ? { return_state: 'under_way' as const } : {}),
    last_status_text: (code && qiantongStatusText(code)) || events[0]?.description || null,
    last_update: null,
    ...(events[0] ? { last_update_local: events[0].local_time } : {}),
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
