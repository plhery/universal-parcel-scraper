import { DateTime } from 'luxon';
import { detectCarrierMatch } from '../../core/detection/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { usStateTimeZone } from '../../core/time/index.js';
import { otherRegionZones } from '../../places/zones.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiOffsetClock, type HualeiRow, type HualeiTenant } from '../gzyl/hualei.js';
import { bytPlace, OFFSET_PLACE } from './place.js';
import { bytStage } from './status.js';

export const PROVIDER = 'BYT';
// The tracker's HTTPS host; `byt56.com.cn:8082` serves the same tracker over plain HTTP.
export const BYT_ORIGIN = 'https://tms.byt56.com.cn';

// A copy BYT writes after some wordings, most often the English again: "The flight has landed(中文:The flight has landed)".
const CHINESE_COPY = /^([\s\S]*?)\s*[(（]中文[:：]([\s\S]*?)[)）]\s*$/;
// Or the same wording again in parentheses: "Arrived at airport,waitting for departure(Arrived at airport,waitting for departure)".
const REPEATED = /^([\s\S]+?)\s*[(（]\1[)）]\s*$/;
// The last-mile carrier's number, after the warehouse changes it: "…, the new tracking number is GFUS…".
const HAND_OFF = /\bthe new tracking number is ([A-Z0-9]{6,40})(?![A-Za-z0-9])/i;
// Or the number alone as a row's whole wording, written when the warehouse labels the parcel for the last mile.
const WAYBILL_ROW = /^\s*([A-Z]{2,4}\d{10,30})\s*$/;
// The state USPS's sentence names after a town: "Available for Pickup -> Your item arrived at the TOWN, ST post office…".
const SENTENCE_STATE = / -> [^,]{0,200},\s*([A-Z]{2})\b/;
// An offset written at the end of a place another way, such as "US+08:00": the row keeps its reading.
const ANY_OFFSET = /[+-]\d{2}:\d{2}$/;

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

/**
 * A row's clock. BYT dates every row on Beijing's clock, USPS's too, whose wall clock is the facility's: a USPS row
 * whose place states an offset a US state of the row keeps is read under it. BYT writes its own rows beside USPS's
 * at the same wall clock, to the second, with no place or one without an offset: such a row is read under the USPS
 * row's offset, its zone named as the neighbour's. A row whose place states another offset, as BYT's "US+08:00", keeps
 * the platform's reading.
 */
function bytClock(row: HualeiRow, rows: readonly HualeiRow[]): 'platform' | HualeiOffsetClock {
  const stated = statedClock(row);
  if (stated) return { offset: stated.offset };
  if (ANY_OFFSET.test(row.location.trim())) return 'platform';
  for (const other of rows) {
    const neighbour = other !== row && other.clock === row.clock ? statedClock(other) : undefined;
    if (neighbour) return neighbour;
  }
  return 'platform';
}

/**
 * The number a row hands the parcel on under: the one the warehouse says is the new tracking
 * number, or a row that is a waybill alone when a partner's own high-confidence rule claims it,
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
  unlabelledPartners: ['gofo'],
};

/** The track interface's reply, or null when it holds no row for the number. */
export const parseBytTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, BYT, readAt);
export const parseBytPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, BYT, readAt);
