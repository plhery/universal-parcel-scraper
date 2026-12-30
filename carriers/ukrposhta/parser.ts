import { DateTime } from 'luxon';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { ChallengeError, IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { paddedDate } from '../../core/time/fields.js';
import { countryCode, firstOccurrence } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { countryZones } from '../../places/zones.js';
import { ukrposhtaReturnCue, ukrposhtaStatus } from './status.js';

const PROVIDER = 'ukrposhta';
const MAX_SCANS = 500;

export function normalizeUkrposhtaNumber(raw: string): string {
  const number = raw.trim().replace(/[\s-]+/g, '').toUpperCase();
  if (/^\d{13}$/.test(number) || isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Ukrposhta requires a 13-digit domestic or valid S10 postal reference');
}

function text(value: unknown, field: string, required = false): string {
  if (value != null && typeof value !== 'string') throw new SchemaError(PROVIDER, `Ukrposhta returned an invalid ${field}`);
  const result = clean(value, 300);
  if (required && !result) throw new SchemaError(PROVIDER, `Ukrposhta omitted ${field}`);
  return result;
}

function envelope(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new SchemaError(PROVIDER, 'Ukrposhta returned an invalid tracking response');
  if (value.code === 'captcha_failed') throw new ChallengeError(PROVIDER, 'Ukrposhta rejected automatic browser verification');
  return value;
}

/** Validate calendar digits without assigning a timezone to the wall clock. */
export function ukrposhtaWallClock(value: string): string | null {
  const raw = paddedDate(value.trim());
  const format = /^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/.test(raw) ? 'dd.MM.yyyy HH:mm'
    : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw) ? "yyyy-MM-dd'T'HH:mm:ss" : null;
  if (!format) return null;
  const date = DateTime.fromFormat(raw, format, { zone: 'UTC' });
  return date.isValid && date.toFormat(format) === raw ? date.toFormat("yyyy-MM-dd'T'HH:mm:ss") : null;
}

/**
 * A scan in Ukraine is dated on Kyiv time. The minute is the precision both
 * sources share, so the status API and the portal date one scan alike. A wall
 * clock the zone skips or repeats stays local.
 */
function minuteIn(local: string, zone: string): string | null {
  const minute = `${local.slice(0, 16)}:00`;
  const parsed = firstOccurrence(DateTime.fromISO(minute, { zone }));
  if (!parsed.isValid || parsed.toISO({ includeOffset: false, suppressMilliseconds: true }) !== minute
    || parsed.getPossibleOffsets().length !== 1) return null;
  return parsed.toISO({ suppressMilliseconds: true });
}

export interface UkrposhtaOverview {
  number: string;
  count: number;
  date: string;
  code: string;
  label: string;
  location: string;
  country: string;
}

export function parseUkrposhtaOverview(payload: unknown, requested: string): UkrposhtaOverview {
  const number = normalizeUkrposhtaNumber(requested);
  const data = envelope(payload);
  // The native unknown response has no returned barcode. It cannot prove
  // absence for this reference, even though the page calls it not found. Its
  // reason tells a host the portal missed it, not that the history was unsettled.
  if (isRecord(data.result) && data.result.message === 'Shipment not found') throw new IndeterminateError(PROVIDER, undefined, { reason: 'portal_not_found' });
  if (!Array.isArray(data.result)) throw new SchemaError(PROVIDER, 'Ukrposhta omitted its parcel overview');
  if (!data.result.length) throw new IndeterminateError(PROVIDER);
  if (data.result.length !== 1) throw new IndeterminateError(PROVIDER, 'Ukrposhta returned an ambiguous parcel overview');
  const row: unknown = data.result[0];
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Ukrposhta returned an invalid parcel overview');
  if (text(row.barcode, 'overview identity', true).toUpperCase() !== number) throw new SchemaError(PROVIDER, 'Ukrposhta returned a different parcel identity');
  if (!Number.isInteger(row.step) || Number(row.step) < 1 || Number(row.step) > MAX_SCANS) throw new IndeterminateError(PROVIDER, 'Ukrposhta returned an unresolved history count');
  return { number, count: Number(row.step), date: text(row.date, 'overview clock'), code: text(row.event, 'overview event code', true),
    label: text(row.eventName, 'overview status', true), location: text(row.name, 'overview location'), country: text(row.country, 'overview country') };
}

/** `reason` is the reason's code, `detail` its words and `postcode` the facility's. */
interface ScanRow {
  date: string; code: string; label: string; location: string; country: string; reason: string; detail: string; postcode: string;
}

/** The scan's words with the reason the row gives for it, unless they already say it. */
function wordingOf(row: ScanRow): string {
  return /\p{L}/u.test(row.detail) && !row.label.toLowerCase().includes(row.detail.toLowerCase())
    ? `${row.label} (${row.detail})` : row.label;
}

/**
 * The name the API gives an office of exchange, and an airport or another post's scan abroad: the
 * kind of facility, not a place. The row keeps its country.
 */
const FACILITY_KIND = /^terminal$/i;

/** A post office in Ukraine has a postcode of five digits. */
const OFFICE_POSTCODE = /^(?!0+$)\d{5}$/;

/**
 * The sending post's own UPU events, its acceptance (EMA) and its outward office of exchange's arrival (EMB) and
 * departure (EMC), which Ukrposhta copies under that post's country. They are on that post's clock, but the post
 * can handle the parcel in another country, as Omniva does in Budapest: the country is not the parcel's place.
 */
const SENDING_POST_EVENTS = new Set(['17100', '27200', '77600']);

/** The clock of the post that sent the parcel, for its own event under a country of one zone other than Ukraine. */
function sendingPostZone(row: ScanRow): string | undefined {
  const country = SENDING_POST_EVENTS.has(row.code) ? countryCode(row.country) : undefined;
  const zones = country && country !== 'UA' ? countryZones(country) : [];
  return zones.length === 1 ? zones[0] : undefined;
}

/**
 * The events of the country an item goes to: its airport, its post taking the item, and its inward office of
 * exchange's arrival and departure, as that post reports them and as UPU's own copies do. The legs before them can
 * name a country the item only flies through.
 */
const DESTINATION_EVENTS = new Set(['4021', '2201', '67300', '97700', '60700', '90800']);

/** The country an item is sent to, from the last such event before a return; the issuer's own is a way back. */
function destinationOf(rows: readonly ScanRow[], number: string): string | undefined {
  const issuer = isValidS10TrackingNumber(number) ? countryCode(number.slice(-2)) : null;
  let reached: string | undefined;
  for (const row of [...rows].reverse()) {
    if (ukrposhtaReturnCue(row.label)) break;
    const country = DESTINATION_EVENTS.has(row.code) ? countryCode(row.country) : null;
    if (country && country !== issuer) reached = country;
  }
  return reached;
}

/** The post office in Ukraine a scan names, by its town and the postcode that is its own. */
function officeOf(row: ScanRow): string {
  return !FACILITY_KIND.test(row.location) && row.location && countryCode(row.country) === 'UA' && OFFICE_POSTCODE.test(row.postcode)
    ? `${row.location}, ${row.postcode}` : '';
}

/** One result from current-first scans, following a return decision into its own leg. */
function project(rows: ScanRow[], number: string): CarrierResult {
  const latest = rows[0]!;
  // Both native histories are current-first. Keep that order across foreign
  // wall clocks or missing dates instead of sorting them as instants. A row
  // naming Ukraine is a Ukrposhta scan; others keep the clock they were given.
  let returnLeg = false;
  const events = new Array<CarrierEvent>(rows.length);
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (ukrposhtaReturnCue(row.label)) returnLeg = true;
    let classified = ukrposhtaStatus(row.code, row.label);
    if (row.reason === '65' || row.reason === '66') classified = { status: 'exception', stage: 'exception' };
    // On its way back, a movement or a wait at a branch, there for the sender, is the return under way.
    if (returnLeg && classified?.stage) {
      const stage = returnLegStage(classified.stage);
      if (stage !== classified.stage) classified = { status: 'exception', stage };
    }
    const local = ukrposhtaWallClock(row.date);
    const sender = sendingPostZone(row);
    const zone = countryCode(row.country) === 'UA' ? 'Europe/Kyiv' : sender;
    const time = local && zone ? minuteIn(local, zone) : null;
    const site = FACILITY_KIND.test(row.location) ? '' : row.location;
    // The sending post's event dated on its clock names no place; one whose clock stays unread keeps its country for it.
    const placed = !(sender && time) && (site || row.country);
    const postcode = officeOf(row) ? row.postcode : '';
    events[index] = {
      description: wordingOf(row), provider_code: row.code,
      ...(placed ? { location: [site, postcode, row.country].filter(Boolean).join(', ') } : {}),
      ...(time ? { time, ...(sender ? { time_zone: sender, time_zone_basis: 'carrier' } : {}) }
        : local ? { local_time: local } : row.date ? { provider_time_text: row.date } : {}),
      ...(classified ? { stage: classified.stage } : {}), ...(returnLeg ? { provider_leg: 'return' } : {}),
    };
  }
  const current = events[0]!;
  const stage = current.stage;
  const status = stage === 'returned' || stage === 'exception' ? 'exception' : ukrposhtaStatus(latest.code)?.status ?? 'unknown';
  // The branch an item waits at is its pickup point. A delivered item was collected there when it waited there last.
  const waiting = returnLeg ? -1 : stage === 'ready_for_pickup' ? 0
    : stage === 'delivered' && lastMovement(events.slice(1)) === 'ready_for_pickup'
      ? events.findIndex(event => event.stage === 'ready_for_pickup') : -1;
  const point = waiting >= 0 ? officeOf(rows[waiting]!) : '';
  const destination = destinationOf(rows, number);
  const seen = new Set<string>();
  const deduplicated = events.filter(event => { const key = JSON.stringify(event); if (seen.has(key)) return false; seen.add(key); return true; });
  // A delivery scan in Ukraine has an instant to date the delivery; a foreign one keeps its wall clock.
  return { status, ...(stage ? { current_stage: stage } : {}), last_status_text: current.description!, last_update: current.time ?? null,
    ...(stage === 'delivered' && current.time ? { delivered_at: current.time } : {}), ...(point ? { pickup_point: point } : {}),
    ...(destination ? { destination_country: destination } : {}), events: deduplicated.slice(0, 100) };
}

/**
 * The status-tracking API's reply to one barcode: a bare array of scans, each naming the
 * barcode and its position in the history.
 */
export function parseUkrposhtaStatuses(payload: unknown, requested: string): CarrierResult {
  const number = normalizeUkrposhtaNumber(requested);
  if (!Array.isArray(payload)) throw new SchemaError(PROVIDER, 'Ukrposhta returned an invalid tracking response');
  if (!payload.length) throw new IndeterminateError(PROVIDER);
  if (payload.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'Ukrposhta returned excessive history');
  const steps = new Set<number>();
  const rows = payload.map((raw: unknown) => {
    if (!isRecord(raw)) throw new SchemaError(PROVIDER, 'Ukrposhta returned an invalid history row');
    if (text(raw.barcode, 'history identity', true).toUpperCase() !== number) throw new SchemaError(PROVIDER, 'Ukrposhta returned a different history identity');
    if (!Number.isInteger(raw.step) || Number(raw.step) < 1 || steps.has(Number(raw.step))) throw new SchemaError(PROVIDER, 'Ukrposhta returned an invalid history position');
    steps.add(Number(raw.step));
    if (!['string', 'number'].includes(typeof raw.event)) throw new SchemaError(PROVIDER, 'Ukrposhta returned an invalid scan code');
    const reason = raw.eventReason_id == null ? '' : cleanScalar(raw.eventReason_id, 16);
    if (raw.eventReason_id != null && !/^\d{1,9}$/.test(reason)) throw new SchemaError(PROVIDER, 'Ukrposhta returned an invalid scan reason code');
    return { step: Number(raw.step), date: text(raw.date, 'scan clock'), code: cleanScalar(raw.event, 64),
      label: text(raw.eventName, 'scan status', true), location: text(raw.name, 'scan location'), country: text(raw.country, 'scan country'),
      reason, detail: text(raw.eventReason, 'scan reason'), postcode: cleanScalar(raw.index, 16) };
  });
  if (rows.some(row => !row.code)) throw new SchemaError(PROVIDER, 'Ukrposhta omitted scan code');
  // The API lists scans oldest first; the position, not the foreign wall clock, orders them.
  return project(rows.sort((a, b) => b.step - a.step), number);
}

/** The portal's day alone, written as its midnight; a day with a time of its own, or none, is not read. */
function estimatedDay(value: unknown): string | null {
  const day = typeof value === 'string' ? /^(\d{4}-\d{2}-\d{2})(?: 00:00:00)?$/.exec(value.trim())?.[1] : undefined;
  return day && DateTime.fromISO(day, { zone: 'UTC' }).isValid ? day : null;
}

export function parseUkrposhtaHistory(payload: unknown, overview: UkrposhtaOverview): CarrierResult {
  const data = envelope(payload);
  if (!isRecord(data.from_to) || !Array.isArray(data.result)) throw new SchemaError(PROVIDER, 'Ukrposhta omitted its parcel history');
  if (![0, false, '0'].includes(data.from_to.ISSEVERALPLACES as number | boolean | string)
    || data.several_places === true) throw new IndeterminateError(PROVIDER, 'Ukrposhta returned a shipment with multiple pieces');
  // This auxiliary flag is false for both positive histories and unknown
  // references. It is not a barcode-recognition signal.
  if (data.date_by_barcode != null && typeof data.date_by_barcode !== 'boolean') throw new SchemaError(PROVIDER, 'Ukrposhta returned an invalid auxiliary date flag');
  if (!data.result.length) throw new IndeterminateError(PROVIDER);
  if (data.result.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'Ukrposhta returned excessive history');
  if (data.result.length !== overview.count) throw new IndeterminateError(PROVIDER, 'Ukrposhta returned incomplete or changed history');
  const checkIdentity = (value: unknown) => {
    if (value != null && text(value, 'history identity', true).toUpperCase() !== overview.number) throw new SchemaError(PROVIDER, 'Ukrposhta returned a different history identity');
  };
  checkIdentity(data.nod_barcode);
  const rows = data.result.map((raw: unknown) => {
    if (!isRecord(raw)) throw new SchemaError(PROVIDER, 'Ukrposhta returned an invalid history row');
    checkIdentity(raw.nod_barcode);
    return { date: text(raw.gtt_date, 'scan clock'), code: text(raw.gtt_event, 'scan code', true),
      label: text(raw.gtt_event_name, 'scan status', true), location: text(raw.gtt_name, 'scan location'), country: text(raw.gtt_country, 'scan country'),
      reason: text(raw.gtt_eventreason_id, 'scan reason code'), detail: text(raw.gtt_eventreason, 'scan reason'),
      postcode: cleanScalar(raw.gtt_index, 16) };
  });
  const latest = rows[0]!;
  const latestClock = ukrposhtaWallClock(latest.date), overviewClock = ukrposhtaWallClock(overview.date);
  // The overview carries seconds that the full native history omits. Bind
  // at the history's minute precision without promoting overview seconds.
  const sameClock = latestClock !== null && overviewClock !== null
    ? latestClock.slice(0, 16) === overviewClock.slice(0, 16) : latest.date === overview.date;
  if (!sameClock || latest.code !== overview.code || latest.label !== overview.label
    || latest.location !== overview.location || latest.country !== overview.country) throw new IndeterminateError(PROVIDER, 'Ukrposhta overview and current history disagree');

  const result = project(rows, overview.number);
  // The town the parcel goes to; a return goes elsewhere.
  const town = result.events!.some(event => event.provider_leg === 'return') ? '' : text(data.from_to.city_to, 'destination town');
  // The day Ukrposhta reckoned from the acceptance and the two postcodes, while the parcel is on its way there.
  const open = !['ready_for_pickup', 'delivered', 'returned'].includes(result.current_stage ?? '') && !result.events!.some(event => event.provider_leg === 'return');
  const expected = open ? estimatedDay(data.from_to.RDDDATE) : null;
  return { ...result, ...(town ? { receiver_address: town } : {}),
    ...(expected ? { expected_delivery: expected } : open ? unreadEstimates({ 'from_to.RDDDATE': data.from_to.RDDDATE }) : {}) };
}

