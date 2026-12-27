import { DateTime } from 'luxon';
import { load } from '../../core/transport/html.js';
import { SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, EventPoint } from '../../core/result/index.js';
import { dayHours, pickupHours, type DayHours } from '../../core/result/pickupHours.js';
import type { Stage } from '../../core/status/index.js';
import { countryTimeZone, firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { LOCKER, NOTICES, STAGES } from './status.js';

/** The status code, of two digits or a parcel locker's three, and the wording of a status cell ("05-Delivered"). */
const STATUS = /^(\d{2,3})-(.+)$/;
const DATE = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// The depot's number before its town, or 0 before the country of a hub ("51 Svitavy", "0 Czech Republic").
const DEPOT = /^\d{1,4} (.+)$/;
/** The scan that puts the parcel on the driver's list, with the round's window in its info ("10:30-13:30"). */
const ROUND = '04';
const WINDOW = /^([01]\d|2[0-3]):([0-5]\d)\s*-\s*([01]\d|2[0-3]):([0-5]\d)$/;
/** A word in small letters without its accents, which Romanian pages write in several ways. */
const bare = (word: string): string => word.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
// The weekdays from Monday on, as the networks' pages write them: Hungarian, Czech, Slovak, English and Romanian.
const WEEKDAYS: readonly (readonly string[])[] = [
  ['hétfő', 'pondělí', 'pondelok', 'monday', 'luni'], ['kedd', 'úterý', 'utorok', 'tuesday', 'marți'],
  ['szerda', 'středa', 'streda', 'wednesday', 'miercuri'], ['csütörtök', 'čtvrtek', 'štvrtok', 'thursday', 'joi'],
  ['péntek', 'pátek', 'piatok', 'friday', 'vineri'], ['szombat', 'sobota', 'saturday', 'sâmbătă'],
  ['vasárnap', 'neděle', 'nedeľa', 'sunday', 'duminică'],
].map((names) => names.map(bare));
const WEIGHT = /^(\d{1,4}(?:[.,]\d{1,3})?)\s*kg$/i;

/** What GLS Online lists for a parcel: its scans newest first and, where the page gives them, the rest. */
export interface GLSOnlineParcel {
  events: CarrierEvent[];
  /** The weight the hub took. */
  weight_kg?: number;
  /** The locker or ParcelShop the parcel waits at, or that a delivered one was collected from. */
  pickup_point?: string;
  /** That point's opening hours, from Monday on, while the parcel waits there. */
  week?: (DayHours | null)[];
  /** The window of the round the parcel is out on, on wall clocks. */
  window?: { from: string; to: string };
}

/** The point a scan's info links on a map: its name, then rows of a label and a value, the postcode, town and street first. */
interface Shop { text: string; town: string; week: (DayHours | null)[]; point?: EventPoint }

/** A point's week from its rows of a weekday and its hours ("Kedd", "08:30-17:00"), in any order; a day without hours is not told. */
function weekOf(rows: readonly (readonly string[])[]): (DayHours | null)[] {
  return WEEKDAYS.map((names) => {
    const told = rows.filter(([day = '']) => names.includes(bare(day)));
    const hours = told.length === 1 ? told[0]![1]! : '';
    return hours ? dayHours(hours.split(/\s*[,;]\s*|(?<=\d)\s+(?=\d)/).map((range) => {
      const [from, until, more] = range.split(/\s*-\s*/);
      return [from, more === undefined ? until : null];
    })) : null;
  });
}

/** The page's address for a national parcel number. */
export function glsOnlineUrl(host: string, number: string): string {
  return `https://${host}/tt_page.php?${new URLSearchParams({ tt_value: number })}`;
}

/**
 * The scans GLS Online lists for the parcel, newest first, or null when the page shows its search
 * form instead: GLS Online does not know the number, as for a parcel only the group's service
 * tracks. The heading must name the whole requested number, since the page also finds a parcel by
 * its sender's reference. Each scan keeps its wall clock as `local_time`, for the network's zone to
 * date. Of the info column only a round's window and the locker or ParcelShop the parcel was left at,
 * with its opening hours, are read: it also holds the sender's MyGLS account.
 */
export function parseGLSOnlinePage(provider: string, html: string, number: string): GLSOnlineParcel | null {
  const $ = load(html);
  const table = $('table.cbst-2');
  if (!table.length) {
    if ($('form[name="frmTT"]').length) return null;
    throw new SchemaError(provider, `${provider} returned an unexpected tracking page`);
  }
  // GLS Online heads an 11-digit number by its 10 digits after the leading zero.
  const heading = /^[^:]{1,40}:\s*(\d{6,14});/.exec(clean(table.find('th').first().text()))?.[1];
  if (heading !== number.replace(/^0(?=\d{10}$)/, '')) throw new SchemaError(provider, `${provider} returned a different parcel`);
  const shopOf = (cell: ReturnType<typeof $>): Shop | undefined => {
    const link = cell.find('a[href]').first();
    const name = clean(link.children('b').first().text(), 120);
    const lines = link.find('tr').toArray().map((line) => $(line).children('td').toArray().map((cell) => clean($(cell).text(), 120)))
      .filter((line) => line.length === 2);
    const [postcode, town, street] = lines.map((line) => line[1]!);
    if (!name || !town || !street || !/^\d[\d ]{2,6}$/.test(postcode ?? '')) return undefined;
    const at = /[?&]q=(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)$/.exec(link.attr('href') ?? '');
    return { text: `${name}\n${street}\n${postcode} ${town}`, town, week: weekOf(lines), ...(at ? { point: { latitude: Number(at[1]), longitude: Number(at[2]) } } : {}) };
  };
  const shops = new Map<string, Shop>();
  const windows = new Map<string, { from: string; to: string }>();
  let weight: number | undefined;
  const scans = table.find('tr').toArray().flatMap((row) => {
    const columns = $(row).children('td');
    const cells = columns.toArray().map((cell) => clean($(cell).text(), 200));
    // The page's last row, "Weight: 0.8 Kg".
    if (cells.length === 2) weight ??= Number(WEIGHT.exec(cells[1]!)?.[1]?.replace(',', '.')) || undefined;
    if (cells.length !== 4) return [];
    const [date, status, depot, info] = cells as [string, string, string, string];
    const time = DATE.exec(date);
    const coded = STATUS.exec(status);
    if (!time || !coded) throw new SchemaError(provider, `${provider} returned an incomplete scan`);
    const clock = `${time[1]}T${time[2]}`;
    const window = coded[1] === ROUND ? WINDOW.exec(info) : null;
    if (window) windows.set(clock, { from: `${time[1]}T${window[1]}:${window[2]}`, to: `${time[1]}T${window[3]}:${window[4]}` });
    // The depot is the one that serves the point, often in another town.
    const shop = shopOf(columns.last());
    if (shop) shops.set(clock, shop);
    const place = shop?.town ?? DEPOT.exec(depot)?.[1] ?? depot;
    return [{ local_time: clock, description: coded[2]!.trim(), provider_code: coded[1]!, ...(place ? { location: place } : {}),
      ...(shop?.point ? { point: shop.point } : {}) }];
  });
  if (scans.length > 200) throw new SchemaError(provider, `${provider} returned too many scans`);
  const events = stageScans(scans);
  // Waiting now, or up to its delivery: nothing but notices came after.
  const before = events.slice(events.findIndex((event) => event.stage === 'delivered') + 1);
  const waited = before.find((event) => event.stage_source === 'carrier_map')?.stage === 'ready_for_pickup'
    ? before.find((event) => event.stage === 'ready_for_pickup' && shops.has(event.local_time!)) : undefined;
  const shop = waited && shops.get(waited.local_time!)!;
  const waits = before.length === events.length;
  const round = events[0]?.stage === 'out_for_delivery' ? events.find((event) => event.provider_code === ROUND) : undefined;
  const window = round && windows.get(round.local_time!);
  return { events, ...(weight ? { weight_kg: weight } : {}), ...(shop ? { pickup_point: shop.text, ...(waits ? { week: shop.week } : {}) } : {}),
    ...(window && window.from < window.to && window.to > round.local_time! ? { window } : {}) };
}

/** The address is wrong or lacks a detail: a failed delivery after a round, else a hold at the depot, where nobody rang. */
const ADDRESS: ReadonlySet<string> = new Set(['18', '20']);

/** The scans staged by their codes, newest first. A notice keeps the stage of the scan before it. */
function stageScans(scans: CarrierEvent[]): CarrierEvent[] {
  let before: Stage | undefined;
  let moved = false;
  const staged = [...scans].reverse().map((scan): CarrierEvent => {
    const code = String(scan.provider_code);
    const listed = STAGES.get(code) ?? (code === LOCKER ? (moved ? 'ready_for_pickup' : 'accepted') : undefined);
    const stage = ADDRESS.has(code) && before !== 'out_for_delivery' && before !== 'failed_attempt' ? 'exception' : listed;
    moved ||= STAGES.has(code) && STAGES.get(code) !== 'registered';
    if (stage) {
      before = stage;
      return { ...scan, stage, stage_source: 'carrier_map' };
    }
    return NOTICES.has(code) && before ? { ...scan, stage: before, stage_source: 'none' } : scan;
  });
  return staged.reverse();
}

/** The zone of the country the parcel reached, on whose clock its recipient reads a time. */
const reachedZone = ({ events }: GLSOnlineParcel, zone: string | undefined): string | undefined =>
  events.map((event) => countryTimeZone(event.location)).find(Boolean) ?? zone;

/** The round's window as instants, on the clock of the country the parcel reached. */
function windowOf(online: GLSOnlineParcel, zone: string | undefined): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  const { window } = online;
  const reached = reachedZone(online, zone);
  if (!window || !reached) return {};
  const instant = (wall: string) => firstOccurrence(DateTime.fromISO(wall, { zone: reached })).toISO({ suppressMilliseconds: true });
  return { expected_delivery_from: instant(window.from), expected_delivery: instant(window.to) };
}

/**
 * The overview's answer with GLS Online's scans: the overview keeps the parcel's status, as the
 * group's service gives it, and the page gives its history, places, last update, weight, pickup
 * point with its hours and the round's window. A collection GLS called off after delivering the parcel leaves it
 * delivered.
 */
export function withGLSOnlineScans(summary: CarrierResult, online: GLSOnlineParcel | null, readAt = new Date()): CarrierResult {
  const scans = online?.events;
  if (!scans?.length) return summary;
  const { weight_kg: weight, pickup_point: point, week } = online!;
  // A point's name opens with its country and postcode ("CZ60000-"); the newest hub can stand in a neighbour's.
  const own = countryTimeZone(/^([A-Z]{2})\d/.exec(point ?? '')?.[1]);
  const hours = week ? pickupHours({ time_zone: own ?? reachedZone(online!, summary.timezone), read_at: readAt.toISOString(), week }) : null;
  const result: CarrierResult = { ...summary, events: scans, ...(scans[0]!.local_time ? { last_update_local: scans[0]!.local_time } : {}),
    ...(weight ? { weight_kg: weight } : {}), ...(point ? { pickup_point: point } : {}),
    ...(hours ? { pickup_hours: hours } : {}),
    ...(['in_transit', 'out_for_delivery'].includes(summary.status ?? '') ? windowOf(online!, summary.timezone) : {}) };
  delete result.summary_only;
  // The overview's heading reads CANCELED when GLS calls a collection off, its driver having found nothing to take
  // ("No parcel for pick-up"). After GLS Online's delivery scan that is a later collection order's, not the parcel's.
  const moved = scans.find((scan) => scan.stage_source === 'carrier_map');
  if (moved?.stage === 'delivered' && summary.current_stage === 'exception' && /\bcancell?ed\b/i.test(summary.last_status_text ?? '')) {
    return { ...result, status: 'delivered', current_stage: 'delivered', last_status_text: moved.description ?? 'Delivered' };
  }
  return result;
}
