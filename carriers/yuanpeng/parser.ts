import type { CarrierResult } from '../../core/result/index.js';
import { canadaProvinceTimeZone, usStateTimeZone } from '../../core/time/index.js';
import { writtenBeforeUsScan } from '../gzyl/gofo-rows.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiOffsetClock, type HualeiRow, type HualeiTenant, type HualeiZoneClock } from '../gzyl/hualei.js';
import { kunExpressClock, repeatsKunExpressRow, splitKunExpressRow } from '../kun-express/parser.js';
import { isYuanpengNotice, yuanpengStage } from './status.js';

export const PROVIDER = 'Yuanpeng';
export const YUANPENG_ORIGIN = 'http://www.yuanpeng56.com:8082';

// The row in which the forwarder names the USPS number the parcel goes on under.
const HAND_OFF = /^Last Mile Tracking Number ([A-Z0-9]{6,40})$/i;

// Royal Mail's offices on the UK line, where its rows are placed: a mail centre, a delivery office, whose name can end
// with its postcode district ("<town> EX40 DO"), a parcel hub.
const ROYAL_MAIL_OFFICE = /^(?:[A-Z][A-Za-z' .-]{0,40}(?: [A-Z]{1,2}\d[A-Z\d]?)? (?:MC|DO)|National Parcel Hub)$/;
// Royal Mail's row of the item's data, which names no office.
const ROYAL_MAIL_DATA = /^Shipment Data Processed$/i;
// NZ Post's titles on the New Zealand line, each with its explanation after a comma.
const NZ_POST_ROW = /(?:^|, )(?:Tracking number allocated to parcel, The sender|Shipment data submitted, The shipment|International arrival, Your item|Cleared for import, Your item|In transit to local depot, Your item|Delivered, Your parcel|(?:Processed at|At local\/regional|Ready for|With) [a-z ]{4,30}, Your (?:item|parcel))\b/;

// Canada Post's scans on the line to Canada: at a town and its province ("SAMPLE TOWN,ON"), the town before the wording too.
const CANADA_TOWN = /^([^,]+),\s*([A-Z]{2})$/;
// Its receipt of the shipper's data, which names no place.
const CANADA_POST_DATA = /^Electronic information submitted by shipper$/i;
const CANADA_POST_PICKUP = /^(?:[^,]*,\s*)?Shipment picked up by Canada Post$/i;

/** The town of a row copied from Canada Post, as its wording starts, and its zone; null for another row. */
function canadaPostTown({ content, location }: Pick<HualeiRow, 'content' | 'location'>): { readonly town: string; readonly zone: string } | null {
  const [, town, province] = CANADA_TOWN.exec(location.trim()) ?? [];
  const zone = canadaProvinceTimeZone(province);
  return town && zone && content.trim().toLowerCase().startsWith(`${town.toLowerCase()},`) ? { town, zone } : null;
}

/**
 * The clock of a row copied from Canada Post, whose own tracking dates the same scans to the second: the town's, but
 * for the pickup, which it gives in UTC, and the shipper's data, which it gives on Ontario's clock.
 */
function canadaPostClock(row: HualeiRow, rows: readonly HualeiRow[]): HualeiZoneClock | HualeiOffsetClock | null {
  const town = canadaPostTown(row);
  if (town && CANADA_POST_PICKUP.test(row.content.trim())) return { offset: '+00:00' };
  if (town) return { zone: town.zone, basis: 'carrier' };
  return CANADA_POST_DATA.test(row.content.trim()) && rows.some(canadaPostTown) ? { zone: 'America/Toronto', basis: 'carrier' } : null;
}

/** A row's wording and place: as Kun Express's rows, and a scan of Canada Post's without the town its place names. */
function splitYuanpengRow(content: string, location: string): { content: string; location: string } {
  const copied = canadaPostTown({ content, location });
  return splitKunExpressRow(copied ? content.trim().slice(copied.town.length + 1) : content, location);
}

/**
 * The clock of a row copied from the post delivering the parcel: Royal Mail's on the UK's and NZ Post's on New
 * Zealand's, as NZ Post's own tracking dates the same scans to the second. Read on Beijing's, a delivery office's
 * morning round came at one in the morning, and New Zealand's newest scans lay ahead of the lookup for five hours.
 */
function yuanpengPostClock(row: HualeiRow, rows: readonly HualeiRow[]): HualeiZoneClock | null {
  const atRoyalMail = (candidate: HualeiRow) => ROYAL_MAIL_OFFICE.test(candidate.location.trim());
  if (atRoyalMail(row) || (ROYAL_MAIL_DATA.test(row.content.trim()) && rows.some(atRoyalMail))) return { zone: 'Europe/London', basis: 'carrier' };
  return NZ_POST_ROW.test(row.content) ? { zone: 'Pacific/Auckland', basis: 'carrier' } : null;
}

// The place of SpeedX's scans on the US line: a town, its state's code and its ZIP code ("EXAMPLE TOWN, IL, 00000").
const US_TOWN_ZIP = /^[^,]+,\s*([A-Z]{2}),?\s*\d{5}(?:-\d{4})?$/;

/**
 * The clock of a row on the US line: Kun Express's reading, but SpeedX's scans, to the second, are on their town's
 * wall clock too, as BYT's copies of them are.
 */
function yuanpengUsClock(row: HualeiRow): ReturnType<typeof kunExpressClock> {
  const clock = kunExpressClock(row);
  return clock === 'platform' && usStateTimeZone(US_TOWN_ZIP.exec(row.location.trim())?.[1]) !== null
    && !writtenBeforeUsScan(row.clock, row.written) ? 'wall' : clock;
}

/**
 * Yuanpeng's US line copies USPS's scans the way Kun Express's does: after their place, with
 * USPS's explanation after an arrow, and more than once. Its own rows come to the second on the
 * platform's Beijing clock, USPS's to the minute on the facility's, so the rows are read as Kun
 * Express reads them, but for SpeedX's and the posts' that the other lines copy to the second.
 */
export const YUANPENG: HualeiTenant = {
  carrier: 'yuanpeng', provider: PROVIDER, origin: YUANPENG_ORIGIN, stage: yuanpengStage,
  notice: (_code, wording) => isYuanpengNotice(wording),
  split: splitYuanpengRow, repeats: repeatsKunExpressRow,
  clock: (row, rows) => yuanpengPostClock(row, rows) ?? canadaPostClock(row, rows) ?? yuanpengUsClock(row),
  handOff: (content) => HAND_OFF.exec(content)?.[1], unlabelledPartners: ['usps'],
  rowBrand: (content) => (/\bCanada Post\b/i.test(content) ? 'Canada Post' : undefined),
};

/** The track interface's reply, or null when it holds no row for the number. */
export const parseYuanpengTrack = (payload: unknown, number: string, readAt?: number): CarrierResult | null =>
  parseHualeiTrack(payload, number, YUANPENG, readAt);
export const parseYuanpengPage = (html: string, number: string, readAt?: number): CarrierResult =>
  parseHualeiPage(html, number, YUANPENG, readAt);
