/**
 * The parcelshop a parcel waits at. SpeedX's page says only "Parcelshop" and its town, but the shop's own scans have the
 * shop's position, and SpeedX's parcelshops are Vinted Go's in the United States, whose public map lists each shop's
 * name, address, position and next openings: the same position, to the scan's six decimals, is the same shop.
 */
import { DateTime } from 'luxon';
import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

/** A position in millionths of a degree, as finely as a scan gives it. */
export interface ShopPosition { latitude: number; longitude: number }

/** A shop as the map lists it: its name, then its street and its town, and when it is open. */
export interface MapShop { point: string; hours: PickupHours | null }

const MAP = 'https://vintedgo.com/en/carrier-locations';
const MICRO = 1_000_000;
// Half the side of the square asked for, some fifty metres: the shop alone, or it and its neighbours.
const AROUND = 500;
const MAX_NODES = 250_000;

/** The position two coordinates give, as the page's strings or the map's numbers, or undefined. */
export function speedxPosition(latitude: unknown, longitude: unknown): ShopPosition | undefined {
  const [north, east] = [latitude, longitude].map((value) =>
    (typeof value === 'number' || (typeof value === 'string' && /^-?\d{1,3}\.\d{4,}$/.test(value)) ? Number(value) : NaN));
  if (!(Math.abs(north!) <= 90 && Math.abs(east!) <= 180) || (north === 0 && east === 0)) return undefined;
  return { latitude: Math.round(north! * MICRO), longitude: Math.round(east! * MICRO) };
}

/** The map's page for the few metres around a position. */
export function shopMapUrl({ latitude, longitude }: ShopPosition): string {
  const bounds = { south: (latitude - AROUND) / MICRO, west: (longitude - AROUND) / MICRO,
    north: (latitude + AROUND) / MICRO, east: (longitude + AROUND) / MICRO };
  return `${MAP}?${new URLSearchParams({ country: 'us', region: 'usa', bounds: JSON.stringify(bounds) })}`;
}

// The map writes a coordinate with seven decimals, so its sixth can round either way.
const same = (left: number, right: number) => Math.abs(left - right) <= 1;

const OPENING = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}(?:[+-]\d{2}:\d{2}|Z)$/;
/** The days ahead a shop's next openings may reach. */
const MOST_DAYS = 14;

/**
 * When a shop is open. The map lists a shop's next three openings on its own clock: its ordinary week, less the closures
 * it entered, so an open day is told as a weekday's hours, which a holiday can change, and a day the list passes over as
 * closed on its date. The last day listed may have more openings than the list had room for: it is left out. So is a day
 * whose opening runs past midnight, and today when nothing more is listed for it.
 */
export function shopHours(shop: Record<string, unknown>, now: Date): PickupHours | null {
  const { open_periods: periods, operational_status: state, time_zone: zone } = shop;
  if (!Array.isArray(periods) || !isRecord(state) || state.status !== 'Normal' || typeof zone !== 'string') return null;
  const today = DateTime.fromJSDate(now, { zone }).startOf('day');
  if (!today.isValid) return null;
  const listed = new Map<string, [string, string][] | null>();
  for (const period of periods) {
    const [, day, from] = OPENING.exec(isRecord(period) ? String(period.opens_at) : '') ?? [];
    const [, end, until] = OPENING.exec(isRecord(period) ? String(period.closes_at) : '') ?? [];
    if (!day || !from || !end || !until) return null;
    const sameDay = end === day || (until === '00:00' && end === DateTime.fromISO(day, { zone: 'UTC' }).plus({ days: 1 }).toISODate());
    const others = listed.get(day);
    listed.set(day, sameDay && others !== null ? [...others ?? [], [from, until]] : null);
  }
  const last = [...listed.keys()].sort().at(-1);
  if (!last || last > today.plus({ days: MOST_DAYS }).toISODate()) return null;
  const week = Array<DayHours | null>(7).fill(null);
  const days: Record<string, DayHours> = {};
  for (let day = today; day.toISODate() < last; day = day.plus({ days: 1 })) {
    const date = day.toISODate();
    const openings = listed.get(date);
    const hours = openings ? dayHours(openings) : openings === undefined && day > today ? [] : null;
    if (hours?.length === 0) days[date] = hours;
    else if (hours && day < today.plus({ days: 7 })) week[day.weekday - 1] = hours;
  }
  return pickupHours({ time_zone: zone, read_at: now.toISOString(), week, days });
}

/** The shop of the map's reply at a position. Rows are the JSON rows of the reply (`flightRows`). No shop there, or two, is none. */
export function shopAt(rows: readonly unknown[], position: ShopPosition, now: Date): MapShop | null {
  const found = new Map<string, MapShop>();
  const stack: unknown[] = [...rows];
  for (let visited = 0; stack.length && visited < MAX_NODES; visited += 1) {
    const node = stack.pop();
    if (Array.isArray(node)) { for (const child of node) stack.push(child); continue; }
    if (!isRecord(node)) continue;
    const at = node.point_type === 'parcel_shop' ? speedxPosition(node.lat, node.lng) : undefined;
    if (at && same(at.latitude, position.latitude) && same(at.longitude, position.longitude)) {
      const [name, street, town, state, postcode] = [node.name, node.address, node.city, node.state, node.postal_code].map((part) =>
        (typeof part === 'string' ? clean(part, 160) : ''));
      const point = [name, street, [town, [state, postcode].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join('\n');
      if (name && street) found.set(point, { point, hours: shopHours(node, now) });
      continue;
    }
    for (const child of Object.values(node)) stack.push(child);
  }
  return found.size === 1 ? [...found.values()][0]! : null;
}
