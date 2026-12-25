import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import type { Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { flashExpressResult, flashExpressWording, withCourier, type FlashExpressScan } from '../flash-express/parser.js';
import { flashExpressPhStage } from './status.js';

export const PROVIDER = 'Flash Express Philippines';
// A long history is a few dozen kilobytes.
export const FLASH_EXPRESS_PH_MAX_BYTES = 512 * 1024;
// P, four digits, six or seven letters and digits and a letter.
const NUMBER = /^P\d{4}[0-9A-Z]{6,7}[A-Z]$/;
// The tracking page shows each scan on Manila's clock; the Philippines keeps one offset all year.
const ZONE = 'Asia/Manila';
// Unix seconds from 2001 to 2286: milliseconds or a date would be a changed reply.
const MIN_SECONDS = 1_000_000_000;
const MAX_SECONDS = 9_999_999_999;
// How the service words a refusal to answer more requests.
const THROTTLED = /too many|too frequent|frequently|rate limit|频繁/i;
// Scans that send the parcel back to its sender: the scans after them are the trip back.
const RETURN_STARTS = new Set(['PENDING_RETURN', 'SYSTEM_AUTO_RETURN']);
// The summary's states for a returned parcel.
const RETURNED_STATES = new Set([7, 9]);
// The return's wording names where it went back to, which is the sender.
const RETURNED_AT = /\breturned\s+at\s+[^.]*\./i;
// The tracker's older courier wording goes on to name the courier, with a staff id
// and a masked phone number, up to the place.
const COURIER = /\s*Courier information[\s\S]*?(?=\s*[,，]\s*【|$)/i;
const COURIER_DETAILS = /^\s*Courier information\s*:?\s*(.*?)\s*\(\d+\)\s*([\d*+-]{6,20})?/i;
// The recipient's and the signer's names can end in marks no name ends in: "Sample Person;-&".
const NAME_TAIL = /[\s;&-]+$/;
const MAX_ROWS = 500;

/** A number for Flash Express Philippines' tracker, in upper case; anything else is not one it issues. */
export function normalizeFlashExpressPhNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Flash Express Philippines numbers are P, four digits, then letters and digits');
  return number;
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 500): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Flash Express Philippines returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** A scan's instant from its Unix seconds, on Manila's clock. */
function scanTime(row: Record<string, unknown>): { time: string; at: number } {
  const seconds = row.routed_at;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < MIN_SECONDS || seconds > MAX_SECONDS) {
    throw new SchemaError(PROVIDER, 'Flash Express Philippines returned an invalid scan time');
  }
  const instant = DateTime.fromMillis(Math.floor(seconds) * 1000, { zone: ZONE });
  return { time: instant.toISO({ suppressMilliseconds: true })!, at: instant.toMillis() };
}

/** The courier's own telephone, which a scan lists apart from its outlet's; it never fails a lookup. */
function staffPhone(row: Record<string, unknown>): string {
  const phone: unknown = Array.isArray(row.staff_phones) ? row.staff_phones[0] : undefined;
  return cleanScalar(phone, 40);
}

function projectRow(row: Record<string, unknown>): (FlashExpressScan & { code: string }) | null {
  const code = text(row, 'route_action', 64);
  const full = text(row, 'message', 1000);
  const message = full.replace(COURIER, '');
  const { description: words, wording, location } = flashExpressWording(code === 'PENDING_RETURN' ? message.replace(RETURNED_AT, 'returned.') : message,
    code, { provinceFirst: true });
  if (!words) throw new SchemaError(PROVIDER, 'Flash Express Philippines returned a scan without wording');
  // A linehaul van scan can come with a dash for its wording, which says nothing.
  if (!/[\p{L}\p{N}]/u.test(words)) return null;
  const { time, at } = scanTime(row);
  const staged = flashExpressPhStage(code, wording);
  // The scan that takes the parcel out names the courier; the pickup's courier went to the sender.
  const details = COURIER_DETAILS.exec(COURIER.exec(full)?.[0] ?? '');
  const courier = staged?.stage === 'out_for_delivery'
    ? { name: clean(details?.[1], 120) || text(row, 'staff_info_name', 120), phone: clean(details?.[2], 40) } : undefined;
  const description = courier ? withCourier(words, courier.name, courier.phone) : words;
  const event: CarrierEvent & { time: string; description: string } = {
    time,
    ...(location ? { location } : {}),
    description,
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  return { event, at, code, ...(courier ? { courier: { name: courier.name, phone: staffPhone(row) || courier.phone } } : {}) };
}

/**
 * Marks the trip back once the parcel is sent back to its sender: the scans
 * from then on keep their codes, their moves are the return under way and
 * their delivery is the return. Returns whether the trip back goes on.
 */
function markReturnLeg(scans: readonly (FlashExpressScan & { code: string })[]): boolean {
  const started = Math.min(...scans.filter((scan) => RETURN_STARTS.has(scan.code)).map((scan) => scan.at));
  for (const { event, at } of scans) {
    if (at < started) continue;
    const stage = event.stage && returnLegStage(event.stage as Stage);
    Object.assign(event, { provider_leg: 'return' }, stage !== event.stage ? { stage, stage_source: 'carrier_map' } : {});
  }
  return Number.isFinite(started) && !scans.some(({ event }) => event.stage === 'returned');
}

/**
 * The reply of the app's `parcels/track_parcel_batch` for one number. It
 * answers HTTP 200 with `code` 1 and `data`, one entry per number asked, which
 * echoes the number in `pno`. A known parcel has its state and its scans,
 * newest first; an unknown number has neither. Only an entry for the whole
 * number asked is read.
 */
export function parseFlashExpressPh(payload: unknown, raw: string): CarrierResult {
  const number = normalizeFlashExpressPhNumber(raw);
  if (!isRecord(payload) || !Object.hasOwn(payload, 'code')) throw new SchemaError(PROVIDER, 'Flash Express Philippines returned an invalid envelope');
  if (payload.code !== 1) {
    if (THROTTLED.test(cleanScalar(payload.message, 200))) throw new RateLimitedError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'Flash Express Philippines did not complete the lookup');
  }
  const data = payload.data;
  if (!Array.isArray(data)) throw new SchemaError(PROVIDER, 'Flash Express Philippines returned a reply without parcels');
  if (data.some((entry) => !isRecord(entry) || typeof entry.pno !== 'string')) {
    throw new SchemaError(PROVIDER, 'Flash Express Philippines returned a parcel without its number');
  }
  const entry = (data as Record<string, unknown>[]).find((candidate) => clean(candidate.pno, 64) === number);
  if (!entry) throw new IndeterminateError(PROVIDER, 'Flash Express Philippines did not answer for the parcel');
  if (entry.state !== undefined && entry.state !== null && typeof entry.state !== 'number') {
    throw new SchemaError(PROVIDER, 'Flash Express Philippines returned an invalid state');
  }
  const rows = entry.parcel_routes ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'Flash Express Philippines returned a parcel with invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Flash Express Philippines returned an oversized history');
  // An unknown number comes back with nothing but itself.
  if (typeof entry.state !== 'number' && !rows.length) throw new NotFoundError(PROVIDER);

  const scans = rows.flatMap((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Flash Express Philippines returned an invalid scan');
    return projectRow(row) ?? [];
  });
  const returning = markReturnLeg(scans);
  // Once the parcel goes back, the courier who tried to deliver it no longer has it.
  const back = scans.some(({ event }) => event.provider_leg === 'return') || RETURNED_STATES.has(entry.state as number);
  // A returned state over a trip back that goes on leaves the stage to the newest scan.
  const state = typeof entry.state === 'number' && !(returning && RETURNED_STATES.has(entry.state)) ? entry.state : undefined;
  // The recipient's name, town and province, who signed, the sender's name and the service's.
  const signed = isRecord(entry.sign_info) ? text(entry.sign_info, 'signer_content', 160).replace(NAME_TAIL, '') : '';
  const service = text(entry, 'express_category_text', 80);
  return { ...flashExpressResult(PROVIDER, back ? scans.map(({ event, at }) => ({ event, at })) : scans, state, {
    name: text(entry, 'dst_name', 160).replace(NAME_TAIL, ''),
    address: [text(entry, 'dst_city_name', 120), text(entry, 'dst_province_name', 120)].filter(Boolean).join(', '),
    signer: signed,
    sender: text(entry, 'src_name', 160),
  }), ...(service ? { service_name: service } : {}) };
}
