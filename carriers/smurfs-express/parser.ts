import { DateTime } from 'luxon';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { countryCode, countryTimeZone, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { chinaClock } from '../china-post/parser.js';
import { smurfsStage, smurfsStatusStage } from './status.js';

export const PROVIDER = "Smurf's Express";
// One parcel's reply is a few kilobytes.
export const SMURFS_MAX_BYTES = 256 * 1024;
// The tracker takes its own waybills and the express carrier's number it hands a parcel over under.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
const CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
// "PORT RICHEY US": an express carrier's place, then its country's code.
const PLACE_COUNTRY = /\s([A-Z]{2})$/;
// The tracker's answer for a number it does not hold: "the number is not in the system".
const UNKNOWN = /^单号系统中不存在[!！]?$/;

/** A number the tracker can be asked: letters, digits and hyphens, in capitals. */
export function normalizeSmurfsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, "Smurf's Express numbers are six to forty letters and digits");
  return number;
}

function text(value: unknown, max = 300): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max) throw new SchemaError(PROVIDER, "Smurf's Express returned an invalid tracking field");
  return clean(value, max);
}

function clock(value: string): string {
  if (CLOCK.test(value)) {
    const local = value.replace(' ', 'T');
    if (DateTime.fromISO(local, { zone: 'UTC' }).isValid) return local;
  }
  throw new SchemaError(PROVIDER, "Smurf's Express returned an invalid scan clock");
}

/**
 * A scan's clock. Smurf's Express writes its own scans in Shenzhen, and the express carrier's
 * scans abroad keep their station's wall clock: the parcel left Hong Kong at 20:05 and reached
 * Memphis at 00:50 the same night. A place's country code dates a country of one clock; a
 * country of several keeps the wall clock alone, for the facade to date by its place.
 */
function scanClock(local: string, place: string): Pick<CarrierEvent, 'local_time' | 'time' | 'time_zone' | 'time_zone_basis'> {
  const country = PLACE_COUNTRY.exec(place)?.[1];
  if (!country || country === 'CN') return chinaClock(local);
  const zone = countryTimeZone(country);
  const time = zone ? isoTime(local, zone) : null;
  return time ? { local_time: local, time: time.iso, time_zone: zone!, time_zone_basis: 'place' } : { local_time: local };
}

/**
 * The express carrier's number the record names, when that carrier's own rules claim it whole at
 * high confidence. The waybill and the transfer number swap places with the number asked.
 */
function handoff(track: Record<string, unknown>, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  for (const name of ['transBillid', 'billid']) {
    const reference = normalizeTrackingNumber(text(track[name], 64)).toUpperCase();
    if (!/^[A-Z0-9]{6,40}$/.test(reference) || reference === number) continue;
    const match = detectCarrierMatch(reference);
    if (match.confidence === 'high' && match.carrier !== 'unknown' && match.carrier !== 'smurfs-express') {
      return { delivery_carrier: match.carrier, delivery_tracking_number: reference };
    }
  }
  return {};
}

/**
 * The reply of the tracker's `?api=track` for one number: `data.returnDatas` holds one answer,
 * bound to the number by `trackNumber`. A known number has its record in `track` and its scans
 * in `items`, newest first; an unknown one has `statusCode` error and a message saying so.
 */
export function parseSmurfs(payload: unknown, raw: string): CarrierResult {
  const number = normalizeSmurfsNumber(raw);
  if (!isRecord(payload) || typeof payload.ok !== 'boolean') throw new SchemaError(PROVIDER, "Smurf's Express returned a reply that is not its tracking JSON");
  if (!payload.ok) throw new TransportError(PROVIDER, "Smurf's Express could not reach its tracking service");
  const answers = isRecord(payload.data) ? payload.data.returnDatas : undefined;
  if (!Array.isArray(answers) || answers.length !== 1 || !isRecord(answers[0])) {
    throw new SchemaError(PROVIDER, "Smurf's Express returned no single tracking answer");
  }
  const answer = answers[0];
  if (normalizeTrackingNumber(text(answer.trackNumber, 64)).toUpperCase() !== number) {
    throw new SchemaError(PROVIDER, "Smurf's Express answered for another number");
  }
  if (answer.statusCode === 'error') {
    if (UNKNOWN.test(text(answer.message))) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, "Smurf's Express returned an error it does not explain");
  }
  const track = answer.track;
  if (answer.statusCode !== 'success' || !isRecord(track)) throw new SchemaError(PROVIDER, "Smurf's Express returned an answer without a record");
  const items = answer.items ?? [];
  if (!Array.isArray(items) || items.length > 500) throw new SchemaError(PROVIDER, "Smurf's Express returned an invalid history");
  const partner = handoff(track, number);
  if (!items.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed',
    deliveryCarrier: partner.delivery_carrier ?? undefined, deliveryTrackingNumber: partner.delivery_tracking_number ?? undefined });
  const events: CarrierEvent[] = items.map((item) => {
    if (!isRecord(item)) throw new SchemaError(PROVIDER, "Smurf's Express returned an invalid scan");
    const description = text(item.info);
    if (!description) throw new SchemaError(PROVIDER, "Smurf's Express returned an empty scan");
    const place = text(item.location, 200);
    const staged = smurfsStage(description);
    return { ...scanClock(clock(text(item.dateTime, 32)), place), description, ...(place ? { location: place } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
  });
  const newest = events[0]!;
  const latest = smurfsStage(newest.description!);
  const summary = smurfsStatusStage(text(track.trackstatusSid, 8));
  const current = latest ?? (summary ? { stage: summary, source: 'carrier_map' as const } : null);
  const country = countryCode(text(track.countryCode, 8));
  return { status: current ? languageStageStatus(current.stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    last_status_text: newest.description!, last_update: newest.time ?? null,
    ...(newest.time ? {} : { last_update_local: newest.local_time }), expected_delivery: null,
    ...(country ? { destination_country: country } : {}), ...partner,
    events: events.slice(0, 100), ...(events.length > 100 ? { history_truncated: true } : {}) };
}
