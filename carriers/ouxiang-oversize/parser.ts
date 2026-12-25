/**
 * The guest tracking view of Ouxiang's TMS (sys.chaodajian.com, `#/cloud/app/tms/client/track?type=1`) posts
 * `key_word=<numbers joined and ended by commas>` to `/cloud/app/tms/transit/api/WebsiteApi?op=Track`. The reply is
 * `{code, remark, tracks}`: code 200 with an empty `tracks` for numbers the system does not hold, or one entry per
 * waybill, `{key_name, ref_no, customer_order, channel_entity, country, review_state, track}`, whose `track` rows are
 * `{track_time, site: {code}, review_state: {key_name}, remark, attachment}`. The view lists the waybill, warehouse and
 * customer order numbers, the service, the destination and the status, then each row's time, site code, status and text.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, countryCode } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { ouxiangStage } from './status.js';

export const CARRIER = 'ouxiang-oversize';
export const PROVIDER = 'Ouxiang Oversize';
export const OUXIANG_MAX_BYTES = 512 * 1024;
// The view takes the waybill, warehouse or customer order number as typed. Taken here as 5 to 40 letters, digits
// and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-20 08:15:00": a row's wall clock, without a zone.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const MAX_WAYBILLS = 20;
const MAX_ROWS = 300;

/** An Ouxiang waybill, warehouse or customer order number, upper case and without spaces. */
export function normalizeOuxiangNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(CARRIER, message); };

// A status is a name, or a record that carries its name in key_name.
const named = (value: unknown, max: number): string => clean(isRecord(value) ? value.key_name : value, max);

function clockOf(value: unknown): string {
  const parts = CLOCK.exec(clean(value, 30));
  const day = parts ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
  if (!parts || !day) return invalid(`${PROVIDER} returned an invalid row time`);
  return `${day}T${parts[4]}:${parts[5]}:${parts[6] ?? '00'}`;
}

function eventOf(row: unknown, index: number): { index: number; event: CarrierEvent & { local_time: string } } {
  if (!isRecord(row)) return invalid(`${PROVIDER} returned an invalid row`);
  const state = named(row.review_state, 120);
  const remark = clean(row.remark, 500);
  if (!state && !remark) return invalid(`${PROVIDER} returned a row without a status or text`);
  const site = isRecord(row.site) ? clean(row.site.code, 40) : '';
  const worded = ouxiangStage(state) ?? ouxiangStage(remark);
  return { index, event: {
    local_time: clockOf(row.track_time), description: remark || state,
    ...(site ? { location: site } : {}),
    ...(worded ? { stage: worded.stage, stage_source: worded.source } : {}),
  } };
}

/**
 * The reply for one number. An empty `tracks` is not found; another code is an inconclusive refusal. Of the waybills
 * listed, those whose waybill, warehouse or customer order number is the one asked are kept; none is a reply for
 * another number, several different ones are ambiguous. Rows keep their wall clock, newest first. `channel_entity` is
 * the service, which the view heads as the means of transport. The customer order number and the rows' attachments stay
 * behind.
 */
export function parseOuxiang(payload: unknown, raw: string): CarrierResult {
  const number = normalizeOuxiangNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') return invalid(`${PROVIDER} returned an invalid reply`);
  if (payload.code !== 200) {
    throw new IndeterminateError(CARRIER, `${PROVIDER} refused the lookup: ${clean(payload.remark, 120) || payload.code}`);
  }
  if (!Array.isArray(payload.tracks) || payload.tracks.length > MAX_WAYBILLS) return invalid(`${PROVIDER} returned an invalid list`);
  if (payload.tracks.length === 0) throw new NotFoundError(CARRIER, `${PROVIDER} has no waybill under this number`);
  if (!payload.tracks.every(isRecord)) return invalid(`${PROVIDER} returned an invalid waybill`);
  const numbers = (waybill: Record<string, unknown>) => [waybill.key_name, waybill.ref_no, waybill.customer_order]
    .map((value) => normalizeTrackingNumber(cleanScalar(value, 64)));
  const matching = payload.tracks.filter((waybill) => numbers(waybill).includes(number));
  if (matching.length === 0) throw new IndeterminateError(CARRIER, `${PROVIDER} answered for another number`);
  const own = matching.filter((waybill) => numbers(waybill)[0] === number);
  const chosen = own.length ? own : matching;
  if (new Set(chosen.map((waybill) => numbers(waybill)[0])).size > 1) {
    throw new IndeterminateError(CARRIER, `${PROVIDER} lists several waybills under this number`);
  }
  const waybill = chosen[0]!;
  const rows = waybill.track ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) return invalid(`${PROVIDER} returned invalid rows`);
  const seen = new Set<string>();
  const events = rows.map(eventOf).filter(({ event }) => {
    const key = JSON.stringify([event.local_time, event.description, event.location ?? '']);
    return !seen.has(key) && Boolean(seen.add(key));
  }).sort((a, b) => b.event.local_time.localeCompare(a.event.local_time) || a.index - b.index).map(({ event }) => event);
  const status = named(waybill.review_state, 120);
  if (!status && events.length === 0) return invalid(`${PROVIDER} returned a waybill without a status or rows`);
  // The waybill's status stages it when the shared rules read it; otherwise its newest row does.
  const worded = (status ? ouxiangStage(status) : null)
    ?? (events[0]?.stage ? { stage: events[0].stage as Stage, source: events[0].stage_source! } : null);
  const destination = countryCode(clean(waybill.country, 60));
  const service = named(waybill.channel_entity, 80);
  const shipment = numbers(waybill)[0];
  return {
    status: worded ? languageStageStatus(worded.stage) : 'unknown',
    ...(worded ? { current_stage: worded.stage, current_stage_source: worded.source } : {}),
    last_status_text: status || events[0]?.description || null,
    last_update: null,
    ...(events[0] ? { last_update_local: events[0].local_time } : {}),
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(service ? { service_name: service } : {}),
    ...(shipment && shipment !== number ? { shipment_number: shipment } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
