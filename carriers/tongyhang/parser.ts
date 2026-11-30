import type { CarrierResult } from '../../core/result/index.js';
import { repeatsBulongguojiRow } from '../bulongguoji/parser.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant } from '../gzyl/hualei.js';
import { splitKunExpressRow } from '../kun-express/parser.js';
import { isTongyhangNotice, tongyhangStage } from './status.js';

export const PROVIDER = 'Tongyhang';
export const TONGYHANG_ORIGIN = 'http://101.33.226.222:8082';

// A row the line places in a country by writing its code ahead of the wording: "US,InTransit_CustomsReleased".
const COUNTRY_LEAD = /^([A-Z]{2}),\s*(\S[\s\S]*)$/u;
// USPS's forecast after a scan, which the tracker copies with it: "In Transit to Next Facility Arriving On Time".
const FORECAST = /^(.+?),? Arriving (?:On Time|Late)$/u;

/**
 * A row copied from USPS loses USPS's explanation after its arrow, as Kun Express's do, and a row
 * of the line's that leads with a country's code, with no place of its own, is placed in that country.
 */
export function splitTongyhangRow(content: string, location: string): { content: string; location: string } {
  const split = splitKunExpressRow(content, location);
  const lead = split.location ? null : COUNTRY_LEAD.exec(split.content);
  return lead ? { content: lead[2]!.trim(), location: lead[1]! } : split;
}

/**
 * Rows keep their wall clocks: the record states no zone, and USPS's and Colissimo's rows come on
 * their own clocks. USPS's row at midnight carries only its day.
 */
export const tongyhangClock = (row: HualeiRow): 'wall' | 'day' => (row.clock.endsWith(' 00:00:00') ? 'day' : 'wall');

/**
 * The tracker copies one USPS scan more than once at the same minute and place, as BULONGGUOJI's
 * does: alone, with USPS's category ahead or its detail after a comma, and with its forecast after
 * it ("In Transit to Next Facility Arriving On Time"). Each longer wording is that scan again.
 */
export const repeatsTongyhangRow = (wording: string, other: string): boolean =>
  repeatsBulongguojiRow(wording, other) || FORECAST.exec(wording)?.[1] === other;

/**
 * Tongyhang's (通云航) own tenant of the Hualei platform. A record keeps the line's number, `TYHZX`
 * and ten digits, as its tracking number, and copies the destination post's scans, USPS's or
 * Colissimo's, without that post's number.
 */
export const TONGYHANG: HualeiTenant = {
  carrier: 'tongyhang', provider: PROVIDER, origin: TONGYHANG_ORIGIN, stage: tongyhangStage, notice: isTongyhangNotice,
  split: splitTongyhangRow, clock: tongyhangClock, repeats: repeatsTongyhangRow, ownNumber: /^TYHZX\d{10}$/,
};

/** The track interface's reply, or null when it holds no row for the number. */
export const parseTongyhangTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, TONGYHANG, readAt);
export const parseTongyhangPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, TONGYHANG, readAt);
