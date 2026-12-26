import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { epochMillisTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { ESTIMATE_CODES, statusMap, WAY_BACK_CODES } from './status.js';

export const CARRIER = 'e-suda';
export const PROVIDER = 'E-Suda';
export const E_SUDA_MAX_BYTES = 1024 * 1024;

const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,40}$/;
// The tracker's answer for a number it shows nothing under: "no tracking update yet, or a wrong number".
const NOT_FOUND = '暂无轨迹更新或错误单号';
const MAX_ROWS = 300;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An E-Suda waybill or reference, upper case and without spaces or hyphens. */
export function normalizeESudaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} tracking numbers are 5 to 40 letters and digits`);
  return number;
}

/**
 * A guest `pod` reply for one number. The tracker answers each number asked with an entry naming it in `trackNo`:
 * either `msg` alone, which the page shows as "no tracking update yet, or a wrong number", or the order with its
 * rows in `podList`. Row times are instants in epoch milliseconds.
 */
export function parseESuda(payload: unknown, raw: string): CarrierResult {
  const number = normalizeESudaNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid reply`);
  if (String(payload.code) !== '0') throw new SchemaError(CARRIER, `${PROVIDER} refused the lookup`);
  const entries = payload.data;
  if (!Array.isArray(entries) || entries.length > 50 || !entries.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid entries`);
  const entry = entries.find((item) => normalizeTrackingNumber(text(item.trackNo, 80)) === number);
  if (!entry) throw new IndeterminateError(CARRIER, `${PROVIDER} answered without the number asked`);

  const message = text(entry.msg, 200);
  if (message === NOT_FOUND) throw new NotFoundError(CARRIER, `${PROVIDER} has no tracking under this number`);
  if (message) throw new SchemaError(CARRIER, `${PROVIDER} refused the number`);
  const rows = entry.podList ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(isRecord)) throw new SchemaError(CARRIER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const events = rows.flatMap((row, index): { event: CarrierEvent; timestamp: number; index: number }[] => {
    const description = text(row.podStatusRemark, 400);
    const code = text(row.podStatusCode, 40);
    // A planned flight, sailing or arrival is no scan, and its time may lie ahead.
    if (!description || ESTIMATE_CODES.has(code) || description.startsWith('预计')) return [];
    const time = epochMillisTime(row.podDatetime);
    if (!time) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid row time`);
    const location = text(row.podStatName, 120);
    const key = JSON.stringify([time.iso, code, description, location]);
    if (seen.has(key)) return [];
    seen.add(key);
    const coded = code ? statusMap.stage(code, description) : undefined;
    const worded = coded ? undefined : classifyWording(description, 'in_transit');
    const staged = coded ? { stage: coded, stage_source: 'carrier_map' }
      : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {};
    return [{ timestamp: time.timestamp, index, event: {
      time: time.iso, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}), ...staged,
      ...(WAY_BACK_CODES.has(code) ? { return_state: 'under_way' } : {}),
    } }];
  })
    .sort((left, right) => right.timestamp - left.timestamp || left.index - right.index)
    .map(({ event }) => event);
  if (!events.length) throw new NoHistoryError(CARRIER);

  // The order's latest status code is the tracker's reading of the whole parcel; without one, or with a planned step's, the newest staged row leads.
  const code = text(entry.lastPodStatusCode, 40);
  const summary = code && !ESTIMATE_CODES.has(code) ? statusMap.stage(code, '') : undefined;
  const lead = summary ? undefined : leadingScan(events, statusMap);
  const stage = (summary ?? lead?.stage) as Stage | undefined;
  const latest = events[0]!;
  // The code of the country the page shows as 目的地.
  const destination = text(entry.destCode, 8).toUpperCase();
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: summary ? 'carrier_map' : lead!.stage_source } : {}),
    ...(code ? { provider_code: code } : {}),
    last_status_text: latest.description ?? null,
    last_update: latest.time ?? null,
    expected_delivery: null,
    ...(/^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}),
    events,
  };
}
