/**
 * YXL Logistics' tracking page, `www.yxlg.com/track.html`, posts `{company: '80300', trackNoList}` to
 * `tms.yxlg.com/ord/order/guest/pod`. The reply is `{code, msg, data}`: `data` lists one entry per number,
 * `{trackNo, orderState, withStatName, destName, lastPodDatetime, podList}`, whose rows are
 * `{podDatetime, podStatName, podStatusRemark}` with times in epoch milliseconds. A number without a track comes back
 * as an entry holding only `trackNo` and `msg`.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, yxlStage } from './status.js';

export const CARRIER = 'yuexi-logistics';
export const PROVIDER = 'YXL Logistics';
// A shipment's reply is a few kilobytes.
export const YXL_MAX_BYTES = 512 * 1024;
const MAX_ENTRIES = 20;
const MAX_ROWS = 300;
// The page splits what is typed at commas. Taken here as one number of 5 to 40 letters, digits and hyphens.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// 2000-01-01 to 2100-01-01, in epoch milliseconds.
const EARLIEST = 946_684_800_000;
const LATEST = 4_102_444_800_000;

const same = (value: unknown, number: string) => typeof value === 'string' && normalizeTrackingNumber(value) === number;

/** A YXL Logistics number, upper case and without spaces. */
export function normalizeYxlNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** An epoch-milliseconds time, as a number or digits, as the instant it names. */
function instant(value: unknown, what: string): string {
  const ms = typeof value === 'number' ? value : typeof value === 'string' && /^\d{12,13}$/.test(value.trim()) ? Number(value) : NaN;
  if (!Number.isInteger(ms) || ms < EARLIEST || ms > LATEST) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid ${what}`);
  return new Date(ms).toISOString();
}

/**
 * The reply for one number. Any code but "0" is an unfinished lookup. Only the entry whose number is the one asked is
 * read. An entry with no row and no state, only the firm's message (暂无轨迹更新或错误单号, no track yet or a wrong
 * number), is not found. Rows keep their instant and station, newest first; the order's state, or else the latest
 * row the shared wording rules read, stages the parcel. The destination is kept when it is a country code or an
 * English country name.
 */
export function parseYxl(payload: unknown, raw: string): CarrierResult {
  const number = normalizeYxlNumber(raw);
  if (!isRecord(payload) || (typeof payload.code !== 'string' && typeof payload.code !== 'number')) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  }
  if (String(payload.code) !== '0') throw new IndeterminateError(CARRIER, `${PROVIDER} did not complete the lookup`);
  const entries = payload.data;
  if (!Array.isArray(entries) || entries.length > MAX_ENTRIES || !entries.every(isRecord)) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  }
  const entry = entries.find((item) => same(item.trackNo, number));
  if (!entry) throw new IndeterminateError(CARRIER, `${PROVIDER} answered for another number`);

  const rows = entry.podList ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid shipment`);
  const state = clean(entry.orderState, 120);
  if (rows.length === 0 && !state) {
    if (cleanScalar(entry.msg, 200)) throw new NotFoundError(CARRIER, `${PROVIDER} has no track under this number`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a shipment without a state or rows`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    const time = instant(row.podDatetime, 'row time');
    const description = clean(row.podStatusRemark, 500);
    if (!description) continue;
    const location = clean(row.podStatName, 200);
    const key = JSON.stringify([time, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = yxlStage(description);
    events.push({ time, description, ...(location ? { location } : {}),
      ...(worded ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  // The page sorts the rows newest first.
  events.sort((a, b) => b.time!.localeCompare(a.time!));
  const ordered = state ? yxlStage(state) : null;
  const lead = leadingScan(events, statusMap);
  const stage = (ordered?.stage ?? lead?.stage) as Stage | undefined;
  const source = ordered ? ordered.source : lead?.stage_source;
  const last = entry.lastPodDatetime !== undefined && entry.lastPodDatetime !== null && entry.lastPodDatetime !== ''
    ? instant(entry.lastPodDatetime, 'last update') : events[0]?.time ?? null;
  const destination = countryCode(clean(entry.destName, 60));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source! } : {}),
    last_status_text: state || events[0]?.description || null,
    last_update: last,
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
