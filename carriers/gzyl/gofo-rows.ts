import { DateTime } from 'luxon';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { firstOccurrence, usStateTimeZone } from '../../core/time/index.js';
import { gofoScanZone } from '../gofo/clock.js';
import type { HualeiRow, HualeiZoneClock } from './hualei.js';
import { otherRegionZones } from '../../places/zones.js';
import { hualeiPlace, namesUsps } from './text.js';

// A US partner's scan a tracker copies under the town and its state's code, as GOFO's hub scans ("EXAMPLE TOWN,IL").
const US_TOWN_STATE = /^([^,]+),\s*([A-Z]{2})$/;
/** The town of a place a tracker writes as a US town and its state's code; null for another place. */
export function hualeiUsTown(place: string): string | null {
  const parts = US_TOWN_STATE.exec(place.trim());
  return parts && usStateTimeZone(parts[2]) ? parts[1]!.trim() : null;
}

// GOFO's label, which a tracker copies in GOFO's words on a line into the United States.
const GOFO_LABEL = /^shipping label created$/i;
/** Whether a row is one a US partner wrote that a tracker copies, on the partner's wall clock: under a US town and state, or GOFO's label. */
export const isHualeiUsPartnerRow = (wording: string, place: string): boolean => GOFO_LABEL.test(wording.trim()) || hualeiUsTown(place) !== null;

// GOFO's own words for its scans in the United States, as a tracker copies them.
const GOFO_WORDING = /\bGOFO\b|^(?:loaded on vehicle|in transit to next facility|out for delivery|delivered\b)/i;

/**
 * The zone of a place a tracker copies from GOFO: that of the station GOFO lists under its name, unless the place is a town
 * written with the code of a state that keeps no such clock ("Newark, NJ" is not GOFO's hub in California): the state's then.
 */
function gofoPlaceZone(place: string, words: string): string | null {
  const [, town, state] = US_TOWN_STATE.exec(place) ?? [];
  const inState = usStateTimeZone(state);
  const station = gofoScanZone(inState ? town! : place, words);
  // A station's code ("ORD02.V") is the station's, whatever state follows it.
  return inState && !(station && (/[\d.]/.test(town!) || otherRegionZones('US', state!).includes(station))) ? inState : station;
}

/**
 * GOFO's clock for a row a tracker copies from it beside its own rows in the same words, null for another row: a
 * scan in GOFO's words at a station GOFO names or at a town and its state's code, on that station's zone or the
 * town's, and GOFO's label, without a place, on Pacific time. A row the platform wrote too soon after its digits for
 * a US clock is on the platform's (`writtenBeforeUsScan`).
 */
export function hualeiGofoClock({ clock, content, location, written }: HualeiRow): HualeiZoneClock | null {
  if (writtenBeforeUsScan(clock, written)) return null;
  const [words, place] = [content.trim(), location.trim()];
  if (place ? !GOFO_WORDING.test(words) : !GOFO_LABEL.test(words)) return null;
  const zone = gofoPlaceZone(place, words);
  return zone ? { zone, basis: 'carrier' } : null;
}

// A record one of whose rows names GOFO is on GOFO's line: USPS writes some of the same words.
const NAMES_GOFO = /\bGOFO\b/i;
// GOFO's round, which it names after the recipient's town and dates on its delivery station's clock.
const GOFO_ROUND = /^(?:out for delivery|delivered\b|delivery failed\b)/i;
// The words of GOFO's that USPS writes too, without its name.
const USPS_SHARED = /^(?:out for delivery|delivered\b|in transit to next facility)/i;

/**
 * GOFO's clock for a row a tracker copies from it at a station without its state, or without a place, on a record
 * whose rows name GOFO: the station's, or that of GOFO's scan nearest in time that the tracker wrote in the same second.
 * A round at a town GOFO does not list is on the clock of the station that sent it out, the one before it: "Peru" is
 * a town in Indiana there, not the country. Null for a row in words both write once the record names USPS as well: the
 * round is then USPS's.
 */
export function hualeiGofoStationClock(row: HualeiRow, rows: readonly HualeiRow[]): HualeiZoneClock | null {
  if (!rows.some(({ content }) => NAMES_GOFO.test(content))) return null;
  if (USPS_SHARED.test(row.content.trim()) && rows.some(({ content }) => namesUsps(content))) return null;
  if (row.location.trim() && GOFO_ROUND.test(row.content.trim()) && !writtenBeforeUsScan(row.clock, row.written)) {
    const own = hualeiGofoClock(row);
    if (own) return own;
    const [station] = rows.filter((other) => digits(other.clock) <= digits(row.clock) && other.location.trim()
      && !GOFO_ROUND.test(other.content.trim()) && hualeiGofoClock(other)).sort((left, right) => digits(right.clock) - digits(left.clock));
    return station ? hualeiGofoClock(station) : null;
  }
  if (row.location.trim() || !row.written || !GOFO_WORDING.test(row.content.trim())) return hualeiGofoClock(row);
  const apart = (other: HualeiRow) => Math.abs(digits(other.clock) - digits(row.clock));
  const [beside] = rows.filter((other) => other.written === row.written && other.location.trim() && hualeiGofoClock(other))
    .sort((left, right) => apart(left) - apart(right));
  return beside ? hualeiGofoClock({ ...beside, clock: row.clock }) : null;
}

// The platform's stamps, on Beijing's clock, and a row's clock, as the track interface writes them.
const HUALEI_CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
const digits = (clock: string | undefined): number => {
  const match = HUALEI_CLOCK.exec(clock?.trim() ?? '');
  return match ? Date.parse(`${match[1]}T${match[2]}Z`) : Number.NaN;
};
// Every US clock is at least twelve hours behind Beijing's.
const US_BEHIND_BEIJING_MS = 12 * 3_600_000;

/**
 * Whether the platform wrote a row less than twelve hours after its clock's digits. Read on a US place's clock, the
 * scan would then come after the row was written, so the row is on the platform's clock: FSQH's copy of GOFO's hub scan
 * written eight hours after its digits, GOFO's own reply giving the same instant on Chicago's clock 14 hours earlier.
 */
export function writtenBeforeUsScan(clock: string, written: string | undefined): boolean {
  const gap = digits(written) - digits(clock);
  return Number.isFinite(gap) && gap < US_BEHIND_BEIJING_MS;
}

// UPS's rows, which a tracker copies in Chinese on UPS's wall clock on the lines UPS delivers: its label, its note
// that the parcel goes to an access point, its scans and its delivery.
const UPS_ROWS = new Set(['发件人已创建标签，但是 UPS 尚未收到包裹。', '等待递送至 UPS Access Point? 地点。', '抵达设施', '离开设施', '已提取',
  'UPS 设施处理', '已装上递送车辆', '准备今天递送', '已递送'].map(normalizeStatusWording));
/** Whether a row is one of UPS's that a tracker copies in Chinese, by its wording: it is on UPS's wall clock. */
export const isHualeiUpsRow = (wording: string): boolean => UPS_ROWS.has(normalizeStatusWording(wording));

// SwiftX's first hub in the United States, which opens its scans, and those scans, each at a hub's or warehouse's town.
const SWIFTX_FIRST_HUB = /^arrived at origin hub$/i;
const SWIFTX_SCAN = /^(?:(?:arrived at|departed) (?:origin|destination) hub|arrived at warehouse|out for delivery|delivered)\.?$/i;
/**
 * Whether a row is one of SwiftX's scans that a tracker copies under a town alone ("SAMPLETOWN"), on the town's wall
 * clock: on Beijing's, its rounds would leave in the evening and its hubs would send their trucks in the afternoon.
 */
export const isHualeiSwiftxRow = ({ clock, content, location, written }: HualeiRow, rows: readonly HualeiRow[]): boolean =>
  location.trim() !== '' && SWIFTX_SCAN.test(content.trim()) && rows.some((row) => SWIFTX_FIRST_HUB.test(row.content.trim()))
  && !writtenBeforeUsScan(clock, written);

/** The result with the wall clocks `zoneOf` places dated in that zone, and the newest scan's instant as the last update. */
export function dateWallClocks(result: CarrierResult, zoneOf: (event: CarrierEvent) => { zone: string; basis: 'carrier' | 'place' | 'destination' } | null): CarrierResult {
  const placed = (event: CarrierEvent) => (!event.time && event.local_time ? zoneOf(event) : null);
  if (!result.events?.some(placed)) return result;
  const events = result.events.map((event): CarrierEvent => {
    const clock = placed(event);
    if (!clock) return event;
    const time = firstOccurrence(DateTime.fromISO(event.local_time!, { zone: clock.zone })).toISO({ suppressMilliseconds: true });
    return time ? { ...event, time, time_zone: clock.zone, time_zone_basis: clock.basis } : event;
  });
  const newest = events[0];
  const { last_update_local: local, ...rest } = result;
  return { ...rest, last_update: newest?.time ?? result.last_update, ...(newest?.time || !local ? {} : { last_update_local: local }), events };
}

/**
 * The result with the rows a tracker copies from GOFO dated on GOFO's clocks: a station GOFO
 * dates on its zone, and its label on Pacific time. GOFO's own reply gives their digits to the second
 * on those clocks; read on Beijing time a hub scan came 14 hours early. A US partner's row at a town
 * GOFO does not list keeps its wall clock, which the state dates.
 */
export const dateHualeiGofoRows = (result: CarrierResult): CarrierResult => dateWallClocks(result, (event) => {
  const description = event.description ?? '';
  const location = hualeiPlace(event.location ?? '');
  if (!isHualeiUsPartnerRow(description, location)) return null;
  const town = hualeiUsTown(location);
  const zone = gofoScanZone(town ?? '', description) && gofoPlaceZone(location, description);
  return zone ? { zone, basis: town ? 'place' : 'carrier' } : null;
});
