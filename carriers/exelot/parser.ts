import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime, mislabeledLocalTime, mislabeledWallTime, zonedTime, type ParsedTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { exelotCodeKey, exelotStage } from './status.js';

export const PROVIDER = 'Exelot';
// A long history is a few kilobytes.
export const EXELOT_MAX_BYTES = 256 * 1024;
const NUMBER = /^XLT\d{9}$/;
// The tracker page's own checks: an ISO clock with its offset, and the clock it prints, which it reads in UTC.
const ISO_CLOCK = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:?\d{2})$/;
const PRINTED_CLOCK = /^\d{1,2} [A-Za-z]{3} \d{4}, (?:0?[1-9]|1[0-2]):[0-5]\d (?:AM|PM)$/i;
// A town and its country code, or a country code alone, as Exelot names the places of its scans.
const PLACE = /^(?:\p{L}[\p{L}\p{M} .'’-]{0,58} )?[A-Z]{2}$/u;
const CODE = /^[0-9A-Z][0-9A-Z-]{0,11}$/i;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** An Exelot number as its tracker looks it up: `XLT` and nine digits. */
export function normalizeExelotNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Exelot numbers are XLT and nine digits');
  return number;
}

function scanTime(row: Record<string, unknown>): ParsedTime {
  const iso = clean(row.dateISO, 40);
  const parsed = ISO_CLOCK.test(iso) ? explicitOffsetTime(iso.replace(/[ t]/, 'T')) : null;
  if (parsed) return parsed;
  // A scan without its ISO clock keeps the one the page prints, in UTC as the page reads it;
  // where a scan has both, they agree.
  const printed = clean(row.date, 40);
  const legacy = PRINTED_CLOCK.test(printed) ? zonedTime(printed, 'd MMM yyyy, h:mm a', 'UTC', { locale: 'en' }) : null;
  if (!legacy) throw new SchemaError(PROVIDER, 'Exelot returned an invalid scan time');
  return legacy;
}

/** Whether a scan happens at the recipient's address: a delivery, a refusal or an attempt. */
const atRecipient = (code: string | null | undefined, stage: string | undefined): boolean =>
  stage === 'delivered' || stage === 'failed_attempt' || exelotCodeKey(code ?? '') === '67';

/**
 * The place of a scan. A delivery, a refusal or an attempt happens at the
 * recipient's address, and its place is kept as Exelot names it, part of that
 * address included; elsewhere only a town with its country code, or a country
 * code, is.
 */
function place(value: unknown, code: string, stage: Stage | undefined): string {
  if (atRecipient(code, stage)) return clean(value, 160);
  const text = clean(value, 64);
  return PLACE.test(text) ? text : '';
}

const CHINA_ZONE = 'Asia/Shanghai';
const PARTNER_CODE = /^43\d$/;
/**
 * On a parcel to China, the scans of the partner that carries it there, placed "CN" or under its codes 430 and 435, which
 * come under "UK": their UTC label is on China's wall clock. Read as UTC, a journey and a delivery round came an hour after
 * the lookups that first listed them; on China's clock, the round leaves at nine, three hours after the local depot's scan.
 */
const inChina = (destination: string, code: string, location: string): boolean =>
  destination === 'CN' && (location === 'CN' || PARTNER_CODE.test(code));

function scan(row: unknown, destination: string): { timestamp: number; event: CarrierEvent } {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Exelot returned an invalid scan');
  const status = clean(row.statusText, 200);
  if (!status) throw new SchemaError(PROVIDER, 'Exelot returned a scan without its status');
  // The courier's note on a scan: whom the parcel was left with, or why it was not delivered.
  const note = clean(row.message, 200);
  const description = note && note.toLowerCase() !== status.toLowerCase() ? `${status} (${note})` : status;
  const main = cleanScalar(row.statusCode, 16);
  const sub = cleanScalar(row.statusSubCode, 16);
  if ((main && !CODE.test(main)) || (sub && (!main || !CODE.test(sub)))) {
    throw new SchemaError(PROVIDER, 'Exelot returned an invalid status code');
  }
  // The page names a scan's status by its code and sub-code together, as `42_14`.
  const code = sub ? `${main}_${sub}` : main;
  const stage = code ? exelotStage(code) : undefined;
  const named = place(row.statusLocations, code, stage);
  // The "UK" of a partner's scan in China is not where it happened.
  const location = destination === 'CN' && named === 'UK' && PARTNER_CODE.test(code) ? '' : named;
  const stated = scanTime(row);
  const chinese = inChina(destination, code, location) && /[+-]00:00$|Z$/.test(stated.iso) ? mislabeledLocalTime(stated.iso, CHINA_ZONE) : null;
  const { iso, timestamp } = chinese ?? stated;
  return { timestamp, event: {
    time: iso,
    ...(chinese ? { local_time: mislabeledWallTime(stated.iso)!, time_zone: CHINA_ZONE, time_zone_basis: 'carrier' as const } : {}),
    description,
    ...(location ? { location } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
  } };
}

// Who took a delivered parcel, in the courier's note on it: "Left with <name>, <phone>". The phone is theirs, and is not read apart.
const LEFT_WITH = /^Left with\s+(\p{L}[\p{L}\p{M} .'’-]{1,79}?)\s*(?:,|$)/iu;

/** Who took the parcel, from the newest delivery's note. */
function signerOf(rows: readonly unknown[], delivery: number): string {
  const row = rows[delivery];
  return isRecord(row) ? LEFT_WITH.exec(clean(row.message, 200))?.[1] ?? '' : '';
}

/** The pickup point the page shows: its name, then its street and town. */
function pickupPoint(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const name = clean(value.name, 120);
  if (!name) return undefined;
  const address = isRecord(value.address) ? value.address : {};
  const street = [clean(address.stAddress, 120), cleanScalar(address.houseNumber, 16)].filter(Boolean).join(' ');
  return [name, street, clean(address.city, 80)].filter(Boolean).join('\n');
}

/**
 * The reply of the lookup Exelot's tracker page makes,
 * `GET apiv2p.exelot.com/api/v2/parcels/tracking/details/{number}`: one parcel
 * per number asked. A number Exelot does not have comes back with its `id` and
 * `parcelStatus: "notFound"`. A parcel it has carries its scans newest first,
 * each with a code, an optional sub-code, its English wording, an ISO clock
 * with its offset and the place of the scan.
 */
export function parseExelot(payload: unknown, raw: string): CarrierResult {
  const number = normalizeExelotNumber(raw);
  if (!Array.isArray(payload) || !payload.length || !payload.every((item) => isRecord(item) && typeof item.id === 'string')) {
    throw new SchemaError(PROVIDER, 'Exelot returned a reply that is not a parcel');
  }
  const parcel = payload[0] as Record<string, unknown>;
  // One number was asked; the one parcel answered must be that number.
  if (payload.length > 1 || normalizeTrackingNumber(parcel.id as string) !== number
    || (parcel.xltID !== undefined && (typeof parcel.xltID !== 'string' || normalizeTrackingNumber(parcel.xltID) !== number))) {
    throw new IndeterminateError(PROVIDER, 'Exelot answered for another parcel');
  }
  const history = parcel.statusHistory;
  if (parcel.parcelStatus === 'notFound') {
    if (Array.isArray(history) && history.length) throw new SchemaError(PROVIDER, 'Exelot returned scans for a parcel it did not find');
    throw new NotFoundError(PROVIDER);
  }
  if (!Array.isArray(history)) throw new SchemaError(PROVIDER, 'Exelot returned a parcel without its history');
  if (history.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Exelot returned an oversized history');
  if (!history.length) throw new NoHistoryError(PROVIDER, 'Exelot has no scans for the parcel yet', { reason: 'listed' });
  const destination = clean(parcel.destinationCountry, 3).toUpperCase();
  // Newest first; scans at the same instant keep the reply's order.
  const scans = history.map((row, index) => ({ ...scan(row, destination), index }))
    .sort((a, b) => b.timestamp - a.timestamp || a.index - b.index);
  const events = scans.map(({ event }) => event);
  const newest = events[0]!;
  const stage = events.find((event) => event.stage)?.stage as Stage | undefined;
  const delivery = stage === 'delivered' ? events.find((event) => event.stage === 'delivered') : undefined;
  const signer = delivery ? signerOf(history, scans.find(({ event }) => event === delivery)!.index) : '';
  // What the parcel's remark asks of the courier, "Please call … before noon".
  const remark = clean(parcel.publicRemark, 300);
  const pickup = pickupPoint(parcel.pudoPoint);
  const address = events.find((event) => event.location && atRecipient(event.provider_code, event.stage ?? undefined))?.location;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(delivery?.time ? { delivered_at: delivery.time } : {}),
    ...(/^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(/\p{L}/u.test(remark) ? { delivery_note: remark } : {}),
    ...(pickup ? { pickup_point: pickup } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
