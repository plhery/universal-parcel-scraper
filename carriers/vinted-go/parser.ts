import { DateTime } from 'luxon';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { isValidGlsParcelNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { hasLuhnCheckDigit } from '../../core/detection/numericChecksums.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectBy, lastMovement } from '../../core/result/pickup.js';
import { dayHours, pickupHours, pointTimeZone, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { vintedGoWording, type VintedGoLanguage } from './language.js';
import { vintedGoCode, vintedGoReturning, vintedGoStage } from './status.js';

export const PROVIDER = 'Vinted Go';
// A parcel's reply is a few kilobytes; its scans and a few questions and answers.
export const VINTED_GO_MAX_BYTES = 512 * 1024;
// Sixteen digits: the label's creation in Unix milliseconds, two more digits
// and a Luhn check digit. The service answers a number whose check fails as if
// it did not exist, whatever its age.
const NUMBER = /^1\d{15}$/;
// `VGS` and fourteen digits, the other number the service answers. They hold
// no timestamp and no Luhn check digit.
const VGS_NUMBER = /^VGS\d{13,14}$/;
// Sixteen capital letters and digits, letters among them, which the service
// answers like the others. A VGS number with a digit missing is not one.
const CODE = /^(?!VGS?\d+$)(?=\d*[A-Z])[A-Z\d]{16}$/;
// A sorting centre's town and country, the only place a scan's wording names
// as the parcel's own. "In transit to" names where it is going. Some towns come
// with a space before the comma.
const SORTING_CENTER = /^(?:Return: )?At sorting center in ([^,]{2,80}?) ?, ([A-Z]{2})$/;
// The point a parcel is on its way to and waits at: a locker, a parcel shop or
// a neighbourhood point.
const ON_ITS_WAY = /^The parcel is on its way to the ([a-z ]{3,40}) \((.{1,120})\)$/;
const READY_AT = /^Ready to collect at the ([a-z ]{3,40})$/;
// The milestones whose scan can carry a new tracking code on another network.
const HANDOVER = new Set(['redirected', 'left_our_network']);
const LEFT_FOR_GERMANY = 'Parcel is on the way to Germany';
const MAX_ROWS = 500;
// A sorting centre's scan can come dated up to hours after the lookup that shows it: not a scan yet.
const CLOCK_SKEW_MS = 5 * 60_000;
const MAX_EVENTS = 100;

/**
 * A number Vinted Go's service answers; anything else is a number Vinted Go does not issue. GLS's twelve-digit
 * parcel number, whose check digit holds, is the number of a parcel GLS carries into Vinted Go's network, which the
 * service answers under it.
 */
export function normalizeVintedGoNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!VGS_NUMBER.test(number) && !CODE.test(number) && !(NUMBER.test(number) && hasLuhnCheckDigit(number))
    && !isValidGlsParcelNumber(number)) {
    throw new InvalidInputError(PROVIDER, 'Vinted Go numbers are sixteen digits starting 1 whose last digit passes the Luhn check, VGS and thirteen or fourteen digits, sixteen capital letters and digits, or a GLS parcel number');
  }
  return number;
}

/** An optional text field; an object, array or other non-scalar is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 500): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new SchemaError(PROVIDER, `Vinted Go returned an invalid ${key}`);
  return typeof value === 'number' ? cleanScalar(value, maxLength) : clean(value, maxLength);
}

interface Scan {
  readonly event: CarrierEvent & { time: string; description: string };
  readonly at: number;
  readonly index: number;
  readonly group: string;
  readonly state: string;
  readonly metadata: Record<string, unknown>;
}

function projectScan(row: unknown, index: number): { id: string; scan: Scan } {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Vinted Go returned an invalid scan');
  const stamp = text(row, 'timestamp', 64);
  const time = explicitOffsetTime(stamp);
  if (!time) throw new SchemaError(PROVIDER, 'Vinted Go returned a scan without an offset time');
  const description = text(row, 'message');
  if (!description) throw new SchemaError(PROVIDER, 'Vinted Go returned a scan without wording');
  const group = text(row, 'group', 64);
  const state = text(row, 'state', 64);
  const stage = vintedGoStage(state, group);
  const place = SORTING_CENTER.exec(description);
  const event = {
    time: time.iso,
    description,
    ...(place ? { location: `${place[1]}, ${place[2]}` } : {}),
    ...(group && state ? { provider_code: vintedGoCode(state, group) } : {}),
    ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
    ...(vintedGoReturning(state, group) ? { return_state: 'under_way' as const } : {}),
  };
  const metadata = isRecord(row.metadata) ? row.metadata : {};
  return { id: text(row, 'id', 64), scan: { event, at: time.timestamp, index, group, state, metadata } };
}

/** The name of the point the scan before a ready-to-collect scan sent the parcel on to, when no redirection came between. */
function pointName(before: readonly Scan[], kind: string): string {
  for (const scan of before) {
    if (scan.group === 'redirected') return '';
    if (scan.group !== 'in_transit') continue;
    const match = ON_ITS_WAY.exec(scan.event.description);
    if (match) return match[1] === kind ? match[2]! : '';
  }
  return '';
}

/** A pickup point as the scans tell it: a name or an address they leave out is empty, and so is an id. */
export interface VintedGoPoint { id: string; name: string; address: string }

/**
 * The point a parcel waits at: its name, from the scan that sent the parcel
 * there, and the address and id its newest ready-to-collect scan gives.
 * On a delivered parcel, the point it was collected from.
 */
function pickupPoint(scans: readonly Scan[], stage: Stage | undefined): VintedGoPoint | null {
  const events = scans.map((scan) => scan.event);
  const ready = scans.findIndex((scan) => scan.event.stage === 'ready_for_pickup');
  if (ready < 0) return null;
  if (stage === 'delivered') {
    if (lastMovement(events.slice(1)) !== 'ready_for_pickup') return null;
  } else if (stage !== 'ready_for_pickup' || ready !== 0) {
    return null;
  }
  const { event, metadata } = scans[ready]!;
  const kind = READY_AT.exec(event.description)?.[1];
  if (!kind) return null;
  // The address and the id only add to the point: one of another type is left out.
  const address = typeof metadata.address === 'string' ? text(metadata, 'address', 200) : '';
  const id = Number.isSafeInteger(metadata.point_id) && Number(metadata.point_id) > 0 ? String(metadata.point_id) : '';
  return { id, name: pointName(scans.slice(ready + 1), kind), address };
}

/** The point's name, then its address. */
export function vintedGoPointText({ name, address }: Pick<VintedGoPoint, 'name' | 'address'>): string {
  return [name, address].filter(Boolean).join('\n');
}

/** The `points` of the first object that has them, anywhere in a row of the map's page. */
function mapPoints(value: unknown): unknown[] | null {
  if (typeof value !== 'object' || value === null) return null;
  if (isRecord(value) && Array.isArray(value.points)) return value.points as unknown[];
  for (const child of Object.values(value)) {
    const points = mapPoints(child);
    if (points) return points;
  }
  return null;
}

/** A point of the map: its name and address, and when it is open. */
export interface VintedGoMapPoint extends Pick<VintedGoPoint, 'name' | 'address'> { hours: PickupHours | null }

/**
 * The point of one id on Vinted Go's public map, from the React Server Components rows of its page, one JSON value a
 * line. The map leaves a neighbourhood point ("social"), which can be a home, unnamed.
 */
export function parseVintedGoMapPoint(page: string, id: string, readAt = Date.now()): VintedGoMapPoint | null {
  for (const line of page.split('\n')) {
    const row = /^[\da-f]+:(?=[[{])(.*"points":.*)$/.exec(line)?.[1];
    if (!row) continue;
    const point = mapPoints(JSON.parse(row))?.find((entry) => isRecord(entry) && String(entry.id) === id);
    if (!isRecord(point)) continue;
    const street = clean(point.address, 160);
    return { name: point.point_type === 'social' ? '' : clean(point.name, 120),
      address: street && [street, clean(point.city, 80), clean(point.country_code, 2)].filter(Boolean).join(', '),
      hours: mapHours(point, readAt) };
  }
  return null;
}

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
/** The days a point's closures are told for: its ordinary week serves no longer. */
const CLOSURE_DAYS = 10;
// The Canary Islands, Madeira and the Azores keep other clocks than their countries, and the map gives no postcode.
const ISLANDS_WEST_OF = -12;

/**
 * When a point of the map is open: its spans by weekday, a day without any closed, and its closures, which the map writes
 * from the first day's midnight to the last day's end. Nothing for one that is out of service, or closed without saying until when.
 */
function mapHours(point: JsonObject, readAt: number): PickupHours | null {
  const zone = typeof point.lng === 'number' && point.lng > ISLANDS_WEST_OF ? pointTimeZone(point.country_code, '') : null;
  const now = DateTime.fromMillis(readAt, { zone: zone ?? 'utc' });
  const spans = Array.isArray(point.business_hours) ? point.business_hours : [];
  const closures = Array.isArray(point.closure_periods) ? point.closure_periods : [];
  const status = isRecord(point.operational_status) ? point.operational_status.status : undefined;
  if (!zone || !spans.length || !spans.every((span) => isRecord(span) && WEEKDAYS.includes(String(span.day)))) return null;
  const week = WEEKDAYS.map((day) => dayHours(spans.filter((span) => (span as JsonObject).day === day)
    .map((span) => [(span as JsonObject).open, (span as JsonObject).close] as const)));
  const days: Record<string, DayHours> = {};
  for (const closure of closures) {
    const [from, until] = isRecord(closure) ? [closure.starts_at, closure.ends_at].map((time) => /^\d{4}-\d{2}-\d{2}(?=T)/.exec(String(time))?.[0]) : [];
    // A closure that can't be read leaves the whole week in doubt.
    if (!from || !until) return null;
    for (let ahead = 0; ahead < CLOSURE_DAYS; ahead++) {
      const day = now.plus({ days: ahead }).toISODate()!;
      if (day >= from && day <= until) days[day] = [];
    }
  }
  if (status === 'Out of service' || (status === 'Closed' && !days[now.toISODate()!])) return null;
  return pickupHours({ time_zone: zone, read_at: now.toUTC().toISO(), week, days });
}

/**
 * The newest new tracking code the parcel was handed over under, with its network when its link names one. A parcel
 * leaving for Germany under a GLS parcel number goes on with GLS Germany under that number, and its scan names no code.
 */
function handover(scans: readonly Scan[], number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  for (const scan of scans) {
    if (scan.state !== 'delivery' || !HANDOVER.has(scan.group)) continue;
    const code = normalizeTrackingNumber(text(scan.metadata, 'tracking_code', 64));
    if (!/^[A-Z0-9]{4,40}$/.test(code) || code === number) {
      if (scan.event.description !== LEFT_FOR_GERMANY || !isValidGlsParcelNumber(number)) continue;
      return { delivery_tracking_number: number, delivery_carrier: 'gls-de' };
    }
    const partner = carrierIdFromPartner('', text(scan.metadata, 'external_link', 500));
    return { delivery_tracking_number: code, ...(partner && partner !== 'vinted-go' ? { delivery_carrier: partner } : {}) };
  }
  return {};
}

/**
 * A collection written a second time: the service follows "Parcel was collected
 * by the recipient" with a bare "Delivered" under the same milestone within a
 * second. The first line says more, so the second is left out.
 */
function collectedAgain(scan: Scan, older: Scan | undefined): boolean {
  return Boolean(older) && scan.group === 'delivered' && older!.group === 'delivered' && scan.state === older!.state
    && scan.at - older!.at < 1000 && /^delivered$/i.test(scan.event.description);
}

/**
 * The reply of `GET /public/v3/tracking_events/{number}`. It does not echo the
 * number: the scans belong to the one in the request's path. Banners and
 * questions in the same reply are never read. The
 * reply is read in English; the scans are then worded as the service words
 * them in `language`. A scan without a stage keeps its English, which the
 * shared wording rules read.
 */
export function parseVintedGo(payload: unknown, raw: string, readAt = Date.now(), language: VintedGoLanguage | 'en' = 'en'): CarrierResult {
  return readVintedGo(payload, raw, readAt, language).result;
}

/** The reply, with the point the parcel waits at or was collected from. */
export function readVintedGo(payload: unknown, raw: string, readAt = Date.now(), language: VintedGoLanguage | 'en' = 'en'): {
  result: CarrierResult; point: VintedGoPoint | null;
} {
  const number = normalizeVintedGoNumber(raw);
  if (!isRecord(payload) || !Array.isArray(payload.tracking_events)) throw new SchemaError(PROVIDER, 'Vinted Go returned an unexpected reply');
  const rows = payload.tracking_events as unknown[];
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Vinted Go returned an oversized history');
  // The tracker treats an empty list like an unknown number, but no reply showed one. Vinted Go
  // answered, so the reason tells it from an outage.
  if (!rows.length) throw new IndeterminateError(PROVIDER, 'Vinted Go returned no scans for the parcel', { reason: 'portal_not_found' });

  const seen = new Set<string>();
  const scans: Scan[] = [];
  rows.forEach((row, index) => {
    const { id, scan } = projectScan(row, index);
    const key = id || JSON.stringify(scan.event);
    // Held back until due, when it comes back with the same instant.
    if (seen.has(key) || scan.at > readAt + CLOCK_SKEW_MS) return;
    seen.add(key);
    scans.push(scan);
  });
  if (!scans.length) throw new SchemaError(PROVIDER, 'Vinted Go returned only scans dated after the lookup');
  // The reply lists scans newest first. Instants order them; equal ones keep its order.
  scans.sort((left, right) => right.at - left.at || left.index - right.index);
  const listed = scans.filter((scan, index) => !collectedAgain(scan, scans[index + 1]));
  const newest = listed[0]!.event;
  const current = newest.stage
    ? { stage: newest.stage as Stage, source: 'carrier_map' }
    : classifyWording(newest.description, 'in_transit');
  const known = current.source !== 'none';
  const stage = known ? current.stage : undefined;
  const point = pickupPoint(listed, stage);
  const pointText = point ? vintedGoPointText(point) : '';
  // The disposal leg after a return ends it: the parcel goes back to nobody.
  const calledOff = (scan: Scan, index: number) => scan.state === 'dispose'
    && listed.slice(index + 1).some((before) => vintedGoReturning(before.state, before.group));
  const worded = (event: Scan['event']) => (event.stage ? { ...event, description: vintedGoWording(event.description, language) } : event);
  const result: CarrierResult = {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current.source } : {}),
    last_status_text: worded(newest).description,
    last_update: newest.time,
    expected_delivery: null,
    ...(stage === 'delivered' ? { delivered_at: newest.time } : {}),
    ...(pointText ? { pickup_point: pointText } : {}),
    ...collectBy(stage, isRecord(payload.meta) ? payload.meta.expiration_time : null),
    ...handover(listed, number),
    events: listed.slice(0, MAX_EVENTS).map((scan, index) => ({
      ...worded(scan.event), ...(calledOff(scan, index) ? { return_state: 'called_off' as const } : {}) })),
    ...(listed.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
  return { result, point };
}

/**
 * A 404 from the service. An unknown number gets an empty body in the type
 * asked for; a number whose label is over six months old gets
 * `shipment_expired`, whether the parcel existed or not. A missing route
 * answers "Not found" in plain text and says nothing about the parcel.
 */
export function parseVintedGoMissing(body: string, contentType: string | null): never {
  const type = (contentType ?? '').toLowerCase();
  if (!body.trim()) {
    if (type.includes('application/json')) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'Vinted Go tracking service is unavailable');
  }
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new IndeterminateError(PROVIDER, 'Vinted Go tracking service is unavailable');
  }
  const code = isRecord(reply) && typeof reply.error_code === 'string' ? reply.error_code : '';
  if (code === 'shipment_expired') {
    throw new IndeterminateError(PROVIDER, 'Vinted Go no longer keeps the history of parcels over six months old', { reason: 'history_expired' });
  }
  throw new IndeterminateError(PROVIDER, 'Vinted Go refused the lookup');
}
