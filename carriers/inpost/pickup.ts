import { DateTime } from 'luxon';
import { SchemaError } from '../../core/errors/index.js';
import { eventPoint, type CarrierResult } from '../../core/result/index.js';
import { collectBy, lastMovement } from '../../core/result/pickup.js';
import { dayHours, type DayHours } from '../../core/result/pickupHours.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { inpostClock } from './clock.js';

// A reminder of a waiting parcel is still the wait; the one at an address (`pickup_reminder_sent_address`) is a failed visit.
const READY = new Set(['ready_to_pickup', 'ready_to_pickup_from_pok', 'pickup_reminder_sent']);

// InPost's codes for a parcel put in a locker and for the reminder that its time there ends.
const IN_LOCKER = 'LMD.1005';
const REMINDER = 'LMD.9001';
// The hours a reminder leaves, by the country of the locker. Poland's terms: one 36 hours after the parcel came leaves 12
// hours, and so does the one before a paid extension ends; one 48 hours after, for a locker behind a door with opening
// hours, leaves 24. The United Kingdom's lockers keep a parcel three days and remind after two.
const HOURS_LEFT = new Map([['PL', 12], ['GB', 24]]);

// How long InPost Poland's terms keep a parcel in a locker, for one it has not reminded of yet: 48 hours, against 72 at a
// shop. They add a day for each day the locker's site is closed, which the reply does not tell. Read on 24 December 2026 in
// https://inpost.pl/sites/default/files/docs/regulaminy/regulamin-uslugi-inpost-paczkomatr-247-obowiazujacy-od-10112026-2402308.pdf
const LOCKER_HOURS = 48;

/** The moment a locker's wait ends: by InPost's newest reminder, or before one, in Poland, by its terms. */
export function inpostDeadline(result: CarrierResult): Pick<CarrierResult, 'pickup_deadline'> {
  const left = HOURS_LEFT.get(result.destination_country ?? '');
  const events = (result.events ?? []).filter((event) => event.stage && event.stage_source !== 'none');
  const moved = events.findIndex((event) => event.stage !== 'ready_for_pickup');
  const wait = moved < 0 ? events : events.slice(0, moved);
  const reminder = wait.find((event) => event.provider_code === REMINDER);
  const placed = wait.find((event) => event.provider_code !== REMINDER);
  // A shop and a temporary locker have hours of their own.
  if (!left || placed?.provider_code !== IN_LOCKER) return {};
  if (!reminder?.time) {
    return result.destination_country === 'PL' && !reminder && placed.time ? collectBy(result.current_stage,
      DateTime.fromISO(placed.time, { setZone: true }).plus({ hours: LOCKER_HOURS }).toISO({ suppressMilliseconds: true })) : {};
  }
  const at = DateTime.fromISO(reminder.time, { setZone: true });
  const after = at.diff(DateTime.fromISO(placed.time ?? '')).as('hours');
  return collectBy(result.current_stage, at.plus({ hours: Math.abs(after - 48) < 1 ? 24 : left }).toISO({ suppressMilliseconds: true }));
}

/** Enrich collection histories only; a planned destination is not a pickup point. */
export function needsInpostPickup(result: CarrierResult): boolean {
  if (result.current_stage === 'ready_for_pickup') return true;
  if (result.current_stage !== 'delivered') return false;
  const events = result.events ?? [];
  const delivered = events.findIndex(event => event.stage === 'delivered');
  return delivered >= 0 && lastMovement(events.slice(delivered + 1)) === 'ready_for_pickup';
}

/** ShipX supplies point details only: hub status, scans and clocks remain authoritative. */
export function parseInpostPickup(payload: unknown, number: string, history: CarrierResult): string | undefined {
  if (!isRecord(payload) || typeof payload.tracking_number !== 'string'
    || payload.tracking_number.toUpperCase().replace(/[\s.-]/g, '') !== number) {
    throw new SchemaError('InPost pickup', 'InPost pickup details did not identify the requested shipment');
  }
  if (!needsInpostPickup(history)) return undefined;
  if (typeof payload.service !== 'string' || !/^inpost_locker_[a-z_]+$/.test(payload.service)) return undefined;
  if (!Array.isArray(payload.tracking_details) || payload.tracking_details.length > 500 || !payload.tracking_details.every(isRecord)) {
    throw new SchemaError('InPost pickup');
  }
  const scans = payload.tracking_details;
  const newest = scans[0];
  const sourceClock = inpostClock(newest?.datetime);
  const hubClock = inpostClock(history.last_update);
  // A point from an older or differently progressed source may precede a redirect. ShipX writes whole seconds, the hub the
  // same scan's milliseconds.
  if (!newest || !sourceClock || !hubClock || sourceClock.timestamp < Math.floor(hubClock.timestamp / 1000) * 1000 || newest.status !== payload.status) return undefined;
  if (history.current_stage === 'ready_for_pickup') {
    if (typeof payload.status !== 'string' || !READY.has(payload.status)) return undefined;
  } else {
    if (payload.status !== 'delivered') return undefined;
    // Unknown movements leave collection uncertain; notices do not move a parcel.
    const beforeDelivery = scans.slice(1).find(scan => !['delivered', 'confirmed'].includes(String(scan.status)));
    if (!beforeDelivery || typeof beforeDelivery.status !== 'string' || !READY.has(beforeDelivery.status)) return undefined;
  }
  const attributes = payload.custom_attributes;
  if (!isRecord(attributes) || !isRecord(attributes.target_machine_detail)) return undefined;
  const point = attributes.target_machine_detail;
  if (!Array.isArray(point.type) || !point.type.some(type => ['parcel_locker', 'pok', 'pop'].includes(String(type)))) return undefined;
  const name = clean(point.name, 80);
  if (!name || (attributes.target_machine_id != null && attributes.target_machine_id !== point.name)) return undefined;
  const address = isRecord(point.address) ? point.address : {};
  const town = clean(address.line2, 200);
  return [name, streetOf(clean(address.line1, 200), town), town].filter(Boolean).join('\n');
}

/** A street without the whole address some Italian points hold in it, "Via Esempio, 1, 00100 Rome, Italy 1" above "00100 Roma". */
function streetOf(line: string, town: string): string {
  const postcode = /^\d{5}(?= )/.exec(town)?.[0];
  const again = postcode ? line.indexOf(`, ${postcode} `) : -1;
  return again > 0 ? line.slice(0, again) : line;
}

/**
 * Puts the point's own position, from the ShipX reply `parseInpostPickup` took it from, on the scans of the wait there and
 * on the collection. An earlier wait, before a scan that moved the parcel, may have been at another locker.
 */
export function placeInpostWait(payload: unknown, history: CarrierResult): void {
  const attributes = isRecord(payload) && isRecord(payload.custom_attributes) ? payload.custom_attributes : {};
  const location = isRecord(attributes.target_machine_detail) ? attributes.target_machine_detail.location : undefined;
  const point = isRecord(location) ? eventPoint(location.latitude, location.longitude) : null;
  if (!point) return;
  for (const event of history.events ?? []) {
    if (!event.stage || event.stage_source === 'none') continue;
    if (event.stage !== 'ready_for_pickup' && event.stage !== 'delivered') return;
    event.point = point;
  }
}

/** A point's week from Monday on. */
export type InpostWeek = (DayHours | null)[];

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const NEVER_CLOSES: InpostWeek = WEEKDAYS.map(() => [['00:00', '24:00']]);
// "24/7", and Polish shops' "PN-ND CZYNNE 24H".
const ROUND_THE_CLOCK = /^(?:24\/7|PN-ND CZYNNE 24H)$/i;

/** The point ShipX's reply names, and its week where the reply itself says it never closes. */
export function inpostTarget(payload: unknown): { name: string; week: InpostWeek | null } {
  const attributes = isRecord(payload) && isRecord(payload.custom_attributes) ? payload.custom_attributes : {};
  const point = isRecord(attributes.target_machine_detail) ? attributes.target_machine_detail : {};
  return { name: clean(point.name, 80), week: ROUND_THE_CLOCK.test(clean(point.opening_hours, 80)) ? NEVER_CLOSES : null };
}

// Hours for the summer or for some weeks alone: "orario estivo", "orario ridotto fino al 28/08".
const FOR_A_WHILE = /\b(?:estiv|ridott|fino al)/i;

/**
 * The week of a point of InPost's public list. One that never closes says so (`location_247`); any other lists when a
 * recipient can come, in minutes after midnight, and is closed on a day without any. Beside that stand hours in words. In
 * Poland both agree. At one Italian shop in four the words give other times, and nothing says which are right: such a
 * point tells nothing.
 */
export function parseInpostPoint(payload: unknown, name: string): InpostWeek | null {
  if (!isRecord(payload) || payload.name !== name) throw new SchemaError('InPost points');
  const words = clean(payload.opening_hours, 300);
  if (payload.status !== 'Operating' || FOR_A_WHILE.test(words)) return null;
  if (payload.location_247 === true) return !words || ROUND_THE_CLOCK.test(words) ? NEVER_CLOSES : null;
  const hours = isRecord(payload.operating_hours_extended) ? payload.operating_hours_extended.customer : null;
  if (!isRecord(hours)) return null;
  const week = WEEKDAYS.map((day) => {
    const spans = hours[day];
    return Array.isArray(spans) ? dayHours(spans.map((span) => isRecord(span) ? [clockOf(span.start), clockOf(span.end)] : [null, null])) : null;
  });
  if (!week.some((day) => day?.length)) return null;
  const said = words ? saidWeek(words) : null;
  return !words || (said && week.every((day, index) => !day || day.flat().map(midnight).join() === said[index])) ? week : null;
}

// Monday to Sunday in Italian and Polish, as short as the words write them.
const DAY_NAMES = [/^(?:lun|pn|pon)/i, /^(?:mar|wt)/i, /^(?:mer|[śs]r)/i, /^(?:gio|cz)/i, /^(?:ven|pt|pi)/i, /^(?:sab|sb|so)/i, /^(?:dom|nd|nie)/i];

/** The times the words give each day from Monday on, '' for one they leave out; null when a word is no day. "Lun-Sab" is a span of days, "Lun-Mar-Mer" three. */
function saidWeek(words: string): string[] | null {
  const week = Array<string>(7).fill('');
  for (const part of words.split(/(?<=\d)[^\d\p{L}]*(?=\p{L})/u)) {
    const names = [...part.matchAll(/\p{L}{2,}/gu)].map(([name]) => DAY_NAMES.findIndex((day) => day.test(name)));
    if (!names.length || names.includes(-1)) return null;
    const times = [...part.matchAll(/(\d{1,2})(?:[:.](\d{2}))?/g)].map(([, hour, minute]) => midnight(`${hour!.padStart(2, '0')}:${minute ?? '00'}`)).join();
    const [from, until] = names as [number, number];
    for (let day = 0; day < 7; day += 1) if (names.length === 2 ? day >= from && day <= until : names.includes(day)) week[day] = times;
  }
  return week;
}

/** A day's end written as the next one's beginning. */
function midnight(time: string): string {
  return time === '00:00' || time === '23:59' ? '24:00' : time;
}

function clockOf(minutes: unknown): string | null {
  return Number.isInteger(minutes) && Number(minutes) >= 0 ? `${Math.floor(Number(minutes) / 60)}:${String(Number(minutes) % 60).padStart(2, '0')}` : null;
}
