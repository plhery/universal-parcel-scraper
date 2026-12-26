import { DateTime } from 'luxon';
import { detectCarrierMatch } from '../../core/detection/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { withoutInternalRows } from '../../core/result/internalRows.js';
import { usStateTimeZone } from '../../core/time/index.js';
import { countryZones, otherRegionZones } from '../../places/zones.js';
import { hualeiGofoClock, writtenBeforeUsScan } from '../gzyl/gofo-rows.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiOffsetClock, type HualeiRow, type HualeiTenant, type HualeiZoneClock } from '../gzyl/hualei.js';
import { uspsPostOffice } from '../usps/postOffice.js';
import { bytPlace, OFFSET_PLACE } from './place.js';
import { bytStage } from './status.js';

export const PROVIDER = 'BYT';
// The tracker's HTTPS host; `byt56.com.cn:8082` serves the same tracker over plain HTTP.
export const BYT_ORIGIN = 'https://tms.byt56.com.cn';

// A copy BYT writes after some wordings, most often the English again: "The flight has landed(中文:The flight has landed)".
const CHINESE_COPY = /^([\s\S]*?)\s*[(（]中文[:：]([\s\S]*?)[)）]\s*$/;
// Or the same wording again in parentheses: "Arrived at airport,waitting for departure(Arrived at airport,waitting for departure)".
const REPEATED = /^([\s\S]+?)\s*[(（]\1[)）]\s*$/;
// The last-mile carrier's number, after the warehouse changes it: "…, the new tracking number is GFUS…"; or as Sunyou
// sends the parcel on: "Departed Sunyou Facility, Carrier Tracking Number: NG…".
const HAND_OFF = /\b(?:the new tracking number is|departed sunyou facility, carrier tracking number:) ?([A-Z0-9]{6,40})(?![A-Za-z0-9])/i;
// Or the number alone as a row's whole wording, written when the warehouse labels the parcel for the last mile.
const WAYBILL_ROW = /^\s*([A-Z]{0,6}\d{10,30})\s*$/;
// The state USPS's sentence names after a town: "Available for Pickup -> Your item arrived at the TOWN, ST post office…".
const SENTENCE_STATE = / -> [^,]{0,200},\s*([A-Z]{2})\b/;
// The offset at the end of a place, written after it in any way: "TOWN;ST;;-05:00", "US-05:00", "US+08:00".
const OFFSET_END = /([+-]\d{2}:\d{2})$/;

/** A row's wording without its Chinese copy, unless the copy is all there is, and its place as `bytPlace` reads it. */
export function splitBytRow(content: string, location: string): { content: string; location: string } {
  const copy = CHINESE_COPY.exec(content);
  const wording = copy ? copy[1]!.trim() || copy[2]!.trim() : content;
  return { content: REPEATED.exec(wording)?.[1]!.trim() ?? wording, location: bytPlace(location) };
}

/** Whether a zone shows a wall clock under the offset. */
function keeps(local: string, offset: string, zone: string): boolean {
  const stated = DateTime.fromISO(`${local.replace(' ', 'T')}${offset}`, { setZone: true });
  return stated.isValid && stated.setZone(zone).offset === stated.offset;
}

/**
 * The offset a USPS row's place states, with the zone of the US state that keeps it at the row's wall clock, on its
 * main clock or another of its own: the state before the offset, or else the one USPS's sentence names. An offset no
 * state of the row keeps is no evidence of USPS's clock: USPS's acceptance in China comes as "NA;;-05:00" at China's
 * wall clock.
 */
function statedClock(row: HualeiRow): { offset: string; zone: string } | undefined {
  const written = OFFSET_PLACE.exec(row.location.trim());
  if (!written) return undefined;
  const offset = written[4]!;
  for (const state of [written[2]!, SENTENCE_STATE.exec(row.content)?.[1]]) {
    const main = usStateTimeZone(state);
    const zone = main ? [main, ...otherRegionZones('US', state!)].find((own) => keeps(row.clock, offset, own)) : undefined;
    if (zone) return { offset, zone };
  }
  return undefined;
}

// The clocks of each record's US leg, worked out once for its rows.
const legClocks = new WeakMap<readonly HualeiRow[], ReadonlyMap<HualeiRow, HualeiOffsetClock>>();

/** The offset at the end of a row's place, as "US-05:00" or a facility's name before it, when a US zone keeps it then. */
function usOffset(row: HualeiRow): string | undefined {
  const offset = OFFSET_END.exec(row.location.trim())?.[1];
  return offset && countryZones('US').some((zone) => keeps(row.clock, offset, zone)) ? offset : undefined;
}

/**
 * The clock of a USPS row at a row's second: its state's, or, when its place ends in an offset without a state read apart
 * (a post office's address, "TOWN, ST -05:00"), that offset on the zone of the last state a row confirmed by then.
 */
function neighbourClock(row: HualeiRow, rows: readonly HualeiRow[], confirmed: ReadonlyMap<HualeiRow, { offset: string; zone: string }>): { offset: string; zone: string } | undefined {
  const beside = rows.filter((other) => other !== row && other.clock === row.clock);
  const stated = beside.map((other) => confirmed.get(other)).find(Boolean);
  if (stated) return stated;
  const offset = beside.map(usOffset).find(Boolean);
  const zone = offset && [...confirmed].filter(([other]) => other.clock <= row.clock).sort(([one], [two]) => two.clock.localeCompare(one.clock))
    .map(([, clock]) => clock.zone).find((own) => keeps(row.clock, offset, own));
  return offset && zone ? { offset, zone } : undefined;
}

/**
 * The clocks of a record's US leg, which starts at the earliest wall clock of a USPS row a state confirms
 * (`statedClock`). Before it, USPS's rows under "-05:00" are China's ("CITY, CHINA-05:00", "US-05:00" on the origin
 * post's notice) at Beijing's wall clock, and keep the platform's reading with BYT's own. On it, every row is read
 * under a US offset or none is, so that no row the leg leaves on Beijing's clock sorts half a day before the scans
 * around it: a row whose place ends in an offset a US zone keeps then is read under it ("US-05:00" on "In Transit to
 * Next Facility"), and a row at the same second as a confirmed one, BYT's own beside USPS's with no place or with the
 * platform's "US+08:00", is that scan, read under its offset on its state's zone as the neighbour's.
 */
function usLegClocks(rows: readonly HualeiRow[]): ReadonlyMap<HualeiRow, HualeiOffsetClock> {
  const cached = legClocks.get(rows);
  if (cached) return cached;
  const confirmed = new Map<HualeiRow, { offset: string; zone: string }>();
  for (const row of rows) {
    const stated = statedClock(row);
    if (stated) confirmed.set(row, stated);
  }
  const start = [...confirmed.keys()].map((row) => row.clock).sort()[0];
  const clocks = new Map<HualeiRow, HualeiOffsetClock>();
  for (const row of start === undefined ? [] : rows) {
    if (row.clock < start! || (!row.content.trim() && !row.location.trim())) continue;
    const offset = confirmed.get(row)?.offset ?? usOffset(row);
    const twin = offset ? undefined : neighbourClock(row, rows, confirmed);
    if (!offset && !twin) {
      clocks.clear();
      break;
    }
    clocks.set(row, offset ? { offset } : twin!);
  }
  legClocks.set(rows, clocks);
  return clocks;
}

// GOFO's scan at a hub in the United States, which BYT can copy without the hub's town.
const GOFO_HUB = /\bGOFO Regional\b/i;

// A place in the United States as SpeedX's rows write it: "Example Town, IL 00000".
const TOWN_STATE_ZIP = /^[^,]+,\s*([A-Z]{2})[,\s]+\d{5}$/;

/** The state's zone for a scan on SpeedX's last mile, which BYT copies on the town's wall clock without an offset. */
function speedxClock(row: HualeiRow, rows: readonly HualeiRow[]): HualeiZoneClock | null {
  const zone = usStateTimeZone(TOWN_STATE_ZIP.exec(row.location.trim())?.[1]);
  return zone && !writtenBeforeUsScan(row.clock, row.written) && rows.some(({ content }) => handOff(content)?.startsWith('SPX'))
    ? { zone, basis: 'carrier' } : null;
}

/**
 * A row's clock: on USPS's leg as `usLegClocks` reads it, GOFO's scans and label on GOFO's clocks, whose own reply gives
 * them at the same digits, SpeedX's on the town's, else on BYT's Beijing clock. A hub scan of GOFO's without its town
 * keeps the hub's wall clock.
 */
function bytClock(row: HualeiRow, rows: readonly HualeiRow[]): 'platform' | 'wall' | HualeiOffsetClock | HualeiZoneClock {
  const { content, location } = splitBytRow(row.content, row.location);
  const clock = usLegClocks(rows).get(row) ?? hualeiGofoClock({ ...row, content }) ?? speedxClock(row, rows);
  if (clock) return clock;
  return !location && GOFO_HUB.test(content) && !writtenBeforeUsScan(row.clock, row.written) ? 'wall' : 'platform';
}

/**
 * The number a row hands the parcel on under: the one the warehouse says is the new tracking
 * number, the one Sunyou's departure names, or a row that is a waybill alone when a partner's own high-confidence rule claims it,
 * since nothing else in such a row says whose number it is.
 */
function handOff(content: string): string | undefined {
  const named = HAND_OFF.exec(content)?.[1];
  if (named) return named;
  const waybill = WAYBILL_ROW.exec(content)?.[1];
  const detected = waybill ? detectCarrierMatch(waybill) : undefined;
  return detected?.confidence === 'high' && BYT.unlabelledPartners!.includes(detected.carrier) ? waybill : undefined;
}

export const BYT: HualeiTenant = {
  carrier: 'byt', provider: PROVIDER, origin: BYT_ORIGIN, stage: bytStage, split: splitBytRow, clock: bytClock, handOff,
  unlabelledPartners: ['gofo', 'speedx', 'usps'],
};

/** The result without the row that is the delivery carrier's waybill alone: the result holds that number, and the row says nothing else. */
function withoutWaybillRow(result: CarrierResult): CarrierResult {
  const { events, delivery_tracking_number: waybill } = result;
  if (!events || !waybill) return result;
  const told = withoutInternalRows(events, (event) => event.description?.toUpperCase() === waybill);
  const newest = told[0];
  if (!newest || newest === events[0]) return { ...result, events: told };
  const spoken: CarrierResult = { ...result, last_status_text: newest.description!, last_update: newest.time ?? null, events: told };
  delete spoken.last_update_local;
  return newest.time ? spoken : { ...spoken, last_update_local: newest.local_time };
}

/** The track interface's reply, or null when it holds no row for the number. */
export function parseBytTrack(payload: unknown, number: string, readAt?: number): CarrierResult | null {
  const result = parseHualeiTrack(payload, number, BYT, readAt);
  return result && withoutWaybillRow(result);
}
export const parseBytPage = (html: string, number: string, readAt?: number): CarrierResult =>
  withoutWaybillRow(parseHualeiPage(html, number, BYT, readAt));

/**
 * USPS's "Available for Pickup" as BYT relays it, with the post office's name, address and hours as the row's place:
 * the row is at the office's town, and the parcel waits at the office. A delivery after it may have been to the door,
 * so the office is named only while the parcel waits.
 */
export function readBytPostOffice(result: CarrierResult): CarrierResult {
  let point: string | undefined;
  const events = result.events?.map((event) => {
    // The platform parts the postcode from the line with commas.
    const office = event.stage === 'ready_for_pickup' && event.location ? uspsPostOffice(event.location.replaceAll(', ', ' ')) : null;
    if (!office) return event;
    point ??= office.point;
    return { ...event, location: office.location };
  });
  return point ? { ...result, ...(result.current_stage === 'ready_for_pickup' ? { pickup_point: point } : {}), events } : result;
}
