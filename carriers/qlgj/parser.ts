import { DateTime } from 'luxon';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierResult } from '../../core/result/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { airportTimeZone, locatePlace, placeTimeZone } from '../../places/index.js';
import { countryZones, hasSeveralClocks } from '../../places/zones.js';
import { dateDhlRows } from '../gzyl/dhl-rows.js';
import type { HualeiRow, HualeiTenant } from '../gzyl/hualei.js';
import { isQlgjDhlGermanRow, isQlgjDhlRow, isQlgjNotice, qlgjEnglish, qlgjStage } from './status.js';

export const PROVIDER = 'Qilin International';
export const QLGJ_ORIGIN = 'http://www.qlgj168.com:8082';

const CHINESE = /[一-鿿]/;
// The places in China the tracker writes in Latin letters, spaced or not ("shen zhen", "shanghai").
const CHINA = /^(?:shen ?zhen|shang ?hai|guang ?zhou|cn|china)$/i;

const PLATFORM_ZONE = 'Asia/Shanghai';
const ROW_CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/;

/** A row's wall clock or writing time on a zone, as an instant. */
const instant = (clock: string | undefined, zone: string): number | undefined => {
  const match = ROW_CLOCK.exec((clock ?? '').trim());
  const at = match ? firstOccurrence(DateTime.fromISO(`${match[1]}T${match[2]}`, { zone })) : undefined;
  return at?.isValid ? at.toMillis() : undefined;
};

/** The clocks a place abroad keeps: its airport's or town's, else every one of its country's. */
function placeZones(location: string): readonly string[] {
  const airport = /^[A-Z]{3}$/.test(location) ? airportTimeZone(location) : null;
  if (airport) return [airport];
  const place = locatePlace(location);
  if (!place) return [];
  if (place.precision === 'country' && hasSeveralClocks(place.country)) return countryZones(place.country);
  const zone = placeTimeZone(place);
  return zone ? [zone] : [];
}

/**
 * Whether the platform wrote a row abroad after its wall clock on Beijing's, but before it on every
 * clock its place keeps: the row is on Beijing's clock. Qilin's customs row in the United States
 * was written an hour after its wall clock read on Beijing's, half a day before any US reading.
 */
function writtenBeforeItsPlace(row: HualeiRow): boolean {
  const written = instant(row.written, PLATFORM_ZONE);
  const platform = instant(row.clock, PLATFORM_ZONE);
  if (written === undefined || platform === undefined || platform > written + CLOCK_SKEW_MS) return false;
  const zones = placeZones(row.location.trim());
  return zones.length > 0 && zones.every((zone) => (instant(row.clock, zone) ?? -Infinity) > written + CLOCK_SKEW_MS);
}

/**
 * Rows in China, placed there or nowhere, are on the platform's Beijing clock. A row placed
 * abroad, such as the flight's arrival at its airport, keeps its wall clock: its zone is not stated.
 * So does a row copied from DHL, placed or not: it is on DHL's clock where DHL scanned the parcel.
 * A row abroad written before its place's clock would date it is on Beijing's.
 */
function qlgjClock(row: HualeiRow): 'platform' | 'wall' {
  const place = row.location.trim();
  if (isQlgjDhlRow(row.content)) return 'wall';
  return !place || CHINESE.test(place) || CHINA.test(place) || writtenBeforeItsPlace(row) ? 'platform' : 'wall';
}

/** Qilin writes Shanghai, where its flights take off, as "SH", Saint Helena's country code. */
const splitQlgjRow = (content: string, location: string) => ({ content, location: location.trim() === 'SH' ? 'Shanghai' : location });

export const QLGJ: HualeiTenant = {
  carrier: 'qlgj', provider: PROVIDER, origin: QLGJ_ORIGIN, stage: qlgjStage, english: qlgjEnglish,
  ownNumber: /^QL\d{13}YQ$/, unlabelledPartners: ['dhl'], clock: qlgjClock, split: splitQlgjRow, notice: (_code, wording) => isQlgjNotice(wording),
};

/** The result with the rows the tracker copies from DHL dated, each keeping its wall clock. */
export const dateQlgjDhlRows = (result: CarrierResult): CarrierResult =>
  dateDhlRows(result, { isRow: isQlgjDhlRow, isGermanRow: isQlgjDhlGermanRow });
