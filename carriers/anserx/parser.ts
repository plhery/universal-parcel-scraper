import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { USPS_ROUTING_BARCODE, uspsPackageIdentifier } from '../../core/detection/usps.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { onlyPlanned, withoutPlanned } from '../../core/result/written.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { anserxTownRow, place } from './place.js';
import { plannedRows } from './plan.js';
import { anserxStage } from './status.js';

export const PROVIDER = 'AnserX';
// A long history is a few kilobytes.
export const ANSERX_MAX_BYTES = 256 * 1024;
// BTY, CN, ten digits and YQ: the numbers the tracker calls its own.
const NUMBER = /^BTYCN\d{10}YQ$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
/** AnserX's own clock, Beijing time, on which it writes its own scans, those abroad too. */
export const ANSERX_ZONE = 'Asia/Shanghai';
const MAX_SHIPMENTS = 10;
const MAX_ROWS = 300;

/** An AnserX number in upper case, as the tracker reads it; anything else is not one AnserX issues. */
export function normalizeAnserxNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'AnserX numbers are BTYCN, ten digits and YQ');
  return number;
}

/**
 * A brand whose numbers AnserX's tracker holds: the name its errors carry and
 * the stages its scan codes give.
 */
export interface AnserxBrand {
  readonly provider: string;
  readonly stage: (code: string, wording: string) => ClassifiedWording | null;
  /** Whether the tracker computes the steps of its parcels (`plannedRows`). */
  readonly computed?: true;
}

const ANSERX: AnserxBrand = { provider: PROVIDER, stage: anserxStage, computed: true };

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 300, provider = PROVIDER): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(provider, `${provider} returned an invalid ${key}`);
  return clean(value, maxLength);
}

/**
 * A scan's `YYYY-MM-DD HH:mm:ss`. AnserX writes its own scans on Beijing time
 * wherever the scan was. The tracker says each time is the scan's place's, but
 * each scan also carries the moment it was entered (`createDate`), on Beijing
 * time, and Mexican delivery scans entered hours before their time on Mexico's
 * clock come after it on Beijing's.
 */
function scanClock(row: Record<string, unknown>, provider: string): string {
  const match = CLOCK.exec(text(row, 'trackingTime', 32, provider));
  const local = match ? `${match[1]}T${match[2]}` : '';
  // Parsing in UTC checks the calendar digits only; the wall clock keeps no offset.
  if (!match || DateTime.fromISO(local, { zone: 'UTC' }).toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(provider, `${provider} returned an invalid scan time`);
  }
  return local;
}

/** The delivery carrier's number, without the recipient's ZIP code a USPS routing barcode opens with. */
function deliveryNumber(raw: string, number: string): string {
  const compact = normalizeTrackingNumber(raw);
  const code = USPS_ROUTING_BARCODE.test(compact) ? uspsPackageIdentifier(compact) ?? '' : compact;
  return /^[A-Z0-9]{4,40}$/.test(code) && code !== number ? code : '';
}

// A US town's state and ZIP code behind a place: "NORCO,CA 92860".
const STATE_ZIP = /^,[A-Z]{2} \d{5}(?:-\d{4})?(?=,)/;

/**
 * A relayed wording that opens with its scan's place, "NORCO,CA 92860,Out for Delivery", cut in two; null for any
 * other. One feed of the delivering carrier's scans words them so.
 */
function placedWording(row: Record<string, unknown>, provider: string): { place: string; wording: string } | null {
  const at = text(row, 'trackingLocation', 120, provider);
  const wording = text(row, 'trackingContentEn', 300, provider);
  if (row.trackingType !== 1 || !at || !wording.startsWith(`${at},`)) return null;
  const end = at.length + (STATE_ZIP.exec(wording.slice(at.length))?.[0].length ?? 0);
  const rest = wording.slice(end + 1).trim();
  return rest ? { place: wording.slice(0, end), wording: rest } : null;
}

function projectRow(row: unknown, number: string, brand: AnserxBrand, beijing: boolean): { key: string; event: CarrierEvent; delivery: string } {
  const { provider } = brand;
  const field = (key: string, maxLength?: number) => text(row as Record<string, unknown>, key, maxLength, provider);
  if (!isRecord(row)) throw new SchemaError(provider, `${provider} returned an invalid scan`);
  const owner = field('waybillNo', 64);
  if (owner && normalizeTrackingNumber(owner) !== number) throw new IndeterminateError(provider, `${provider} returned a scan of another shipment`);
  const code = field('trackingCode', 64);
  if (code && !CODE.test(code)) throw new SchemaError(provider, `${provider} returned an invalid scan code`);
  // The English wording, as the page's English view shows it; the Chinese one when there is none.
  const placed = placedWording(row, provider)
    ?? (row.trackingType === 0 ? anserxTownRow(field('trackingLocation', 120), field('trackingContentEn')) : null);
  const description = placed?.wording || field('trackingContentEn') || field('trackingContentCn');
  if (!description) throw new SchemaError(provider, `${provider} returned a scan without wording`);
  const local = scanClock(row, provider);
  const location = place(placed?.place ?? field('trackingLocation', 120));
  const staged = brand.stage(code, description);
  // A delivering carrier's scan relayed as it is (`trackingType` 1) keeps that
  // carrier's clock: USPS's delivery at "11:33 am" is relayed as 11:33. AnserX's
  // own scans are on Beijing time, and so are those of the feed that opens its
  // wordings with their places.
  const relayed = row.trackingType === 1 && !beijing;
  const event: CarrierEvent = {
    local_time: local,
    ...(relayed ? {} : { time: isoTime(local, ANSERX_ZONE)!.iso, time_zone: ANSERX_ZONE, time_zone_basis: 'carrier' as const }),
    ...(location ? { location } : {}),
    description,
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  return { key: JSON.stringify([local, code, description, location]), event, delivery: deliveryNumber(field('deliveryNo', 64), number) };
}

/**
 * The reply of the tracking page's `getTrackInfo` for one number: a list of
 * the shipments it found, each with its scans newest first. A number it does
 * not know leaves the list empty and is counted as abnormal, which the page
 * shows as nothing found. The shipment must be the number asked. The
 * customer's account code and order reference in it are not read.
 */
export function parseAnserx(payload: unknown, raw: string): CarrierResult {
  return parseAnserxReply(payload, normalizeAnserxNumber(raw), ANSERX);
}

/**
 * The tracker's reply for a number of AnserX's or of a brand whose numbers it
 * holds, already normalized by that brand's rules.
 */
export function parseAnserxReply(payload: unknown, number: string, brand: AnserxBrand): CarrierResult {
  const { provider } = brand;
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(provider, `${provider} returned an invalid envelope`);
  if (payload.code !== 0) throw new IndeterminateError(provider, `${provider} did not complete the lookup`);
  const data = payload.data;
  if (!isRecord(data) || !Array.isArray(data.list) || typeof data.abnormalCount !== 'number') {
    throw new SchemaError(provider, `${provider} returned a reply without its result list`);
  }
  if (!data.list.length) {
    if (data.abnormalCount > 0) throw new NotFoundError(provider);
    throw new SchemaError(provider, `${provider} returned an empty result`);
  }
  if (data.list.length > MAX_SHIPMENTS) throw new SchemaError(provider, `${provider} returned an oversized result`);
  if (!data.list.every((item) => isRecord(item) && typeof item.waybillNo === 'string')) {
    throw new SchemaError(provider, `${provider} returned a shipment without its number`);
  }
  const shipment = (data.list as Record<string, unknown>[]).find((item) => normalizeTrackingNumber(clean(item.waybillNo, 64)) === number);
  if (!shipment) throw new IndeterminateError(provider, `${provider} answered for another shipment`);
  const rows = shipment.tksTrackingDetailDTOList ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(provider, `${provider} returned a shipment with invalid scans`);
  if (rows.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an oversized history`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const own: CarrierEvent[] = [];
  const relayed = new Set<string>();
  // Its newest scans are entered hours before their time on the town's own clock; on Beijing's every scan comes before
  // its entry, and USPS's rounds start in the morning.
  const beijing = rows.some((row) => isRecord(row) && placedWording(row, provider) !== null);
  for (const row of rows) {
    const scan = projectRow(row, number, brand, beijing);
    if (scan.delivery) relayed.add(scan.delivery);
    if (seen.has(scan.key)) continue;
    seen.add(scan.key);
    events.push(scan.event);
    if (isRecord(row) && row.trackingType === 0) own.push(scan.event);
  }
  if (!events.length) throw new NoHistoryError(provider);
  // The rows the tracker computed are its plan; the delivering carrier's scans it relays stay.
  const planned = brand.computed ? plannedRows(own) : new Set<CarrierEvent>();
  const { scans, ahead } = withoutPlanned(events, (event) => planned.has(event));
  if (!scans.length) throw onlyPlanned(provider, `${provider} lists only the steps it computes`, ahead!);
  // Newest first, as the page lists them; an oldest-first reply is turned round.
  const newestFirst = (scans[0]!.local_time as string) < (scans.at(-1)!.local_time as string) ? scans.reverse() : scans;

  const newest = newestFirst[0]!;
  const current = newestFirst.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  // The delivery number (派送单号) of the carrier that delivers at destination:
  // the shipment's, else the one its scans carry.
  const delivery = deliveryNumber(text(shipment, 'deliveryNo', 64, provider), number) || (relayed.size === 1 ? [...relayed][0]! : '');
  const country = cleanScalar(shipment.destinationCountry, 8).toUpperCase();
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.time ? {} : { last_update_local: newest.local_time! }),
    expected_delivery: null,
    ...(delivery ? { delivery_tracking_number: delivery } : {}),
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    events: newestFirst,
    ...(ahead ?? {}),
  };
}
