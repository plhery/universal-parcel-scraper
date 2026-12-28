import { DateTime } from 'luxon';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierResult } from '../../core/result/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { airportTimeZone, locatePlace, placeTimeZone } from '../../places/index.js';
import { countryZones, hasSeveralClocks } from '../../places/zones.js';
import { dateDhlRows } from '../gzyl/dhl-rows.js';
import { hualeiBritishClock, hualeiColissimoClock, isHualeiAirAgentRow } from '../gzyl/europe-rows.js';
import type { HualeiOffsetClock, HualeiRow, HualeiTenant, HualeiZoneClock } from '../gzyl/hualei.js';
import { isQlgjDhlGermanRow, isQlgjDhlRow, isQlgjNotice, qlgjEnglish, qlgjStage } from './status.js';

export const PROVIDER = 'Qilin International';
export const QLGJ_ORIGIN = 'http://www.qlgj168.com:8082';

const CHINESE = /[一-鿿]/;
// The tracker's echo of a row after it: "Out for Delivery(中文:Out for Delivery)".
const ECHO = /\s*[(（]中文[:：].*$/s;
// The line's own steps abroad in English, at the airport or without a place.
const LINE_ABROAD = /^(?:arrived at destinated airport|arrived at customs clearance warehouse|customs clearance completed)\.?$/i;
// Another line, through Amsterdam, writes the end of the clearance in the same words as this one, on the airport's clock.
const CLEARED = /^customs clearance completed\.?$/i;
// The landing as the line spells it since, with these capitals: in others it is the airport's own row, on its clock.
const LINE_LANDING = /^Arrived at Destination Airport\.?$/;
// The deliverer's scans without a place: Royal Mail's or another courier's, and Sameday's in Bulgaria.
const DELIVERER = new RegExp(`^(?:${[
  'shipment received in depot', 'out for delivery', 'delivered(?: to sender)?', 'undeliverable - return to sender', 'shipment misrouted',
  'arrived processing center', 'sorter exit', 'the courier will deliver the parcel soon\\b.*', 'the parcel was redirected\\b.*',
].join('|')})\\.?$`, 'i');
// The label La Poste or DHL copies, which the tracker writes on UTC's clock, as JRT's does.
const LABEL_IN_UTC = /^shipment information received$/;
// The same label in the capital the line's own row has too.
const LABEL = /^shipment information received$/i;
// The places in China the tracker writes in Latin letters, spaced or not ("shen zhen", "shanghai").
const CHINA = /^(?:shen ?zhen|shang ?hai|guang ?zhou|cn|china)$/i;

const PLATFORM_ZONE = 'Asia/Shanghai';
const MINUTE_MS = 60_000;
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

/** Whether the airport of this row has an English row of its own, on its clock: a landing or a clearance the line's steps don't word so. */
function airportWritesItself(row: HualeiRow, rows: readonly HualeiRow[]): boolean {
  const place = row.location.trim();
  return /^[A-Z]{3}$/.test(place) && rows.some((other) => {
    const content = other.content.replace(ECHO, '').trim();
    return other.location.trim() === place && !CHINESE.test(content) && !LINE_ABROAD.test(content) && !LINE_LANDING.test(content) && !writtenBeforeItsPlace(other);
  });
}

/** Whether a row abroad, read on its place's clock, is within a minute of this row read on UTC's. */
function meetsPartnerInUtc(row: HualeiRow, rows: readonly HualeiRow[]): boolean {
  const own = instant(row.clock, 'UTC');
  return own !== undefined && rows.some((other) => {
    const zones = other.location.trim() ? placeZones(other.location.trim()) : [];
    return zones.length === 1 && zones[0] !== PLATFORM_ZONE && Math.abs((instant(other.clock, zones[0]!) ?? Infinity) - own) <= MINUTE_MS;
  });
}

/**
 * Rows in China, placed there or nowhere, are on the platform's Beijing clock, and so are the line's
 * own steps abroad and every row worded in Chinese, China Post's copies of a partner's scans included:
 * its arrival at Athens came six hours after the airport's own row in English. The air agent's rows abroad are too
 * (`isHualeiAirAgentRow`). Another partner's row placed
 * abroad in English keeps its wall clock: its zone is not stated. So does the deliverer's without a
 * place, and a row copied from DHL, placed or not: it is on DHL's clock where DHL scanned the parcel.
 * The end of the clearance is on the airport's clock where the airport's other rows are: on Beijing's it would come before
 * the clearance it ends.
 * A row abroad written before its place's clock would date it is on Beijing's. The label is on UTC's clock where that
 * puts it beside a deliverer's row, as InPost's in Poland.
 */
function qlgjClock(row: HualeiRow, rows: readonly HualeiRow[]): 'platform' | 'wall' | HualeiZoneClock | HualeiOffsetClock {
  const place = row.location.trim();
  const content = row.content.replace(ECHO, '').trim();
  if (isQlgjDhlRow(row.content)) return 'wall';
  if (CLEARED.test(content) && airportWritesItself(row, rows) && !writtenBeforeItsPlace(row)) return 'wall';
  if (CHINESE.test(content) || LINE_ABROAD.test(content) || LINE_LANDING.test(content) || isHualeiAirAgentRow({ ...row, content })) return 'platform';
  if (!place && (LABEL_IN_UTC.test(content) || (LABEL.test(content) && meetsPartnerInUtc(row, rows)))) return { offset: '+00:00' };
  const deliverer = hualeiBritishClock(row) ?? hualeiColissimoClock(row);
  if (deliverer) return deliverer;
  if (!place) return DELIVERER.test(content) ? 'wall' : 'platform';
  return CHINESE.test(place) || CHINA.test(place) || writtenBeforeItsPlace(row) ? 'platform' : 'wall';
}

/** Qilin writes Shanghai, where its flights take off, as "SH", Saint Helena's country code. */
const splitQlgjRow = (content: string, location: string) => ({ content, location: location.trim() === 'SH' ? 'Shanghai' : location });

export const QLGJ: HualeiTenant = {
  carrier: 'qlgj', provider: PROVIDER, origin: QLGJ_ORIGIN, stage: qlgjStage, english: qlgjEnglish,
  ownNumber: /^QL\d{13}YQ$/, unlabelledPartners: ['dhl'], clock: qlgjClock, split: splitQlgjRow, notice: (_code, wording) => isQlgjNotice(wording),
  returnArrives: true,
};

/** The result with the rows the tracker copies from DHL dated, each keeping its wall clock. */
export const dateQlgjDhlRows = (result: CarrierResult): CarrierResult =>
  dateDhlRows(result, { isRow: isQlgjDhlRow, isGermanRow: isQlgjDhlGermanRow });
