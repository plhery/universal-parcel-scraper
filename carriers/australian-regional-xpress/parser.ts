import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { arxStage } from './status.js';

export const PROVIDER = 'Australian Regional Xpress';
// ARX's reply gives every scan one wall clock without an offset: its own, in New South Wales.
export const TIMEZONE = 'Australia/Sydney';
export const ARX_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 200;
// The form on its site takes any text. Its own numbers are ARX and ten digits.
const NUMBER = /^(?=.*\d)[A-Z0-9]{6,30}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}(?::\d{2})?)$/;

/** A number for ARX's tracker: six to thirty letters and digits. */
export function normalizeArxNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Australian Regional Xpress numbers are six to thirty letters and digits');
  return number;
}

function scan(row: unknown): CarrierEvent {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Australian Regional Xpress returned an invalid scan');
  const description = clean(row.eventDetails, 300);
  const clock = CLOCK.exec(clean(row.trackEventDateOccured, 40));
  const time = clock ? isoTime(`${clock[1]}T${clock[2]}`, TIMEZONE) : null;
  if (!description || !time) throw new SchemaError(PROVIDER, 'Australian Regional Xpress returned a scan without its wording or time');
  const location = clean(row.location, 120);
  const code = clean(row.statusCode, 40);
  const stage = arxStage(description);
  return {
    time: time.iso, time_zone: TIMEZONE, time_zone_basis: 'carrier', description, ...(location ? { location } : {}),
    ...(code ? { provider_code: code } : {}), ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}),
  };
}

/**
 * The reply to `PUT /v1/jpd/api/arx/trackParcels`: one entry for each number ARX holds, with the parcel's
 * `articleId` and its `trackingEvents`. A number it does not hold has no entry, so its reply is an empty list.
 */
export function parseArx(body: string, number: string): CarrierResult {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, 'Australian Regional Xpress returned a reply that is not JSON');
  }
  if (!Array.isArray(reply)) throw new SchemaError(PROVIDER, 'Australian Regional Xpress returned an invalid reply');
  if (!reply.length) throw new NotFoundError(PROVIDER, 'Australian Regional Xpress holds no parcel for this number');
  if (!reply.every((entry) => isRecord(entry) && typeof entry.articleId === 'string')) {
    throw new SchemaError(PROVIDER, 'Australian Regional Xpress returned a parcel without its number');
  }
  const parcels = (reply as { articleId: string; trackingEvents?: unknown }[])
    .filter((entry) => normalizeTrackingNumber(entry.articleId) === number);
  if (parcels.length !== 1) throw new IndeterminateError(PROVIDER, 'Australian Regional Xpress answered for another parcel');
  const rows = parcels[0]!.trackingEvents;
  if (rows === null || (Array.isArray(rows) && !rows.length)) {
    throw new NoHistoryError(PROVIDER, 'Australian Regional Xpress lists the parcel without scans', { reason: 'listed' });
  }
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'Australian Regional Xpress returned a parcel without its scans');

  const listed = rows.map(scan);
  // Scans of one minute keep the order of the list, whichever end it starts from.
  if (listsNewestFirst(listed) === false) listed.reverse();
  const events = listed.sort((left, right) => Date.parse(right.time!) - Date.parse(left.time!));
  const newest = events[0]!;
  const current = events.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(current ? { current_stage: stage!, current_stage_source: current.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    ...(stage === 'delivered' ? { delivered_at: current!.time! } : {}),
    expected_delivery: null,
    timezone: TIMEZONE,
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
    events: events.slice(0, MAX_EVENTS),
  };
}
