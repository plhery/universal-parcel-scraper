import { DateTime } from 'luxon';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { comparablePlace } from '../../core/result/repeats.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { dateHualeiGofoRows, hualeiGofoStationClock, isHualeiUpsRow, isHualeiUsPartnerRow } from '../gzyl/gofo-rows.js';
import { dateHualeiDpdRows, hualeiBritishClock, hualeiColissimoClock, hualeiGofoFranceClock, isHualeiDpdScan } from '../gzyl/europe-rows.js';
import { HUALEI_ZONE, hualeiDpdRow, parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { uspsScanZone } from '../usps/clock.js';
import { isLingdongArrivalForecast, isLingdongFlightBooked, lingdongShown, lingdongStage, repeatsLingdongRow } from './status.js';

export const PROVIDER = 'Lingdong International';
export const LINGDONG_ORIGIN = 'http://tms.lingdong56.com:8082';

// UPS's scan at its town and state, as the tracker copies it in Chinese ("EXAMPLE TOWN,PA,US").
const UPS_TOWN = /^[^,]+,\s*[A-Z]{2},\s*US$/;
// A place in the United States, as UPS's rows name the country in Chinese ("US") and in English ("United States").
const US_COUNTRY = /(?:^|,)\s*(?:US|United States)$/i;
const US_ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'];

/**
 * The result without UPS's rows in Chinese that the tracker also lists in UPS's English. On a line UPS
 * delivers, the tracker copies each UPS scan in Chinese on UPS's wall clock ("EXAMPLE TOWN,PA,US"), and
 * in English, after UPS's category or not, on Beijing time ("EXAMPLE TOWN, PA, United States"): the
 * English row at that town whose instant shows the Chinese row's wall clock on a US clock is that scan,
 * kept once in English. A row in Chinese alone keeps its wall clock, which its town dates.
 */
export function withoutLingdongUpsCopies(result: CarrierResult): CarrierResult {
  const english = (result.events ?? []).filter((event) => event.time && US_COUNTRY.test(event.location ?? ''));
  if (!english.length) return result;
  const town = (place: string | undefined) => comparablePlace((place ?? '').replace(US_COUNTRY, ''));
  const copy = (event: CarrierEvent) => !event.time && event.local_time !== undefined && US_COUNTRY.test(event.location ?? '')
    && english.some((other) => {
      const [shown, wording] = [other.description?.toLowerCase() ?? '', event.description?.toLowerCase() ?? ''];
      return wording !== '' && (shown === wording || shown.endsWith(`, ${wording}`)) && town(other.location) === town(event.location)
        && US_ZONES.some((zone) => DateTime.fromISO(other.time!, { setZone: true }).setZone(zone).toFormat("yyyy-LL-dd'T'HH:mm:ss") === event.local_time);
    });
  return result.events!.some(copy) ? { ...result, events: result.events!.filter((event) => !copy(event)) } : result;
}

// USPS's scan at a town, under the town, its state and its ZIP code ("EXAMPLE TOWN, IL 00000").
const USPS_TOWN = /,\s*[A-Z]{2}\s+\d{5}(?:-\d{4})?$/;
// The zone some of the platform's writes take for every US facility's wall clock.
const EASTERN = 'America/New_York';
// The tracker's echo of a row's English after it: "Accepted at USPS Facility(中文:Accepted at USPS Facility)".
const ECHO = /\(中文:.*\)$/s;
const minute = (time: string, zone: string) => DateTime.fromISO(time, { setZone: true }).setZone(zone).toFormat("yyyy-LL-dd'T'HH:mm");
// USPS's status, before its sentence and the echo.
const uspsStatus = (description: string) => normalizeStatusWording(description.replace(ECHO, '').split(' -> ')[0]!);

/**
 * The result without the copies of USPS's scans the platform wrote on another clock. It writes USPS's
 * wall clocks on Beijing time from the facility's zone, but some of its writes take Eastern time for
 * every facility, so a scan at a Chicago facility comes again an hour early, and the rows it echoes
 * after their English keep the facility's wall clock, half a day early on Beijing time. A row whose
 * instant shows, on Eastern time, or on Beijing time for an echoed row, the wall clock that a row of
 * the same status at that place, written at another time, shows on the place's zone is that row's copy.
 */
export function withoutLingdongMisreadUspsCopies(result: CarrierResult): CarrierResult {
  const events = result.events ?? [];
  const platform = (event: CarrierEvent) => Boolean(event.time) && !event.time_zone && !US_COUNTRY.test(event.location ?? '');
  const copy = (event: CarrierEvent) => {
    const zone = platform(event) && event.location ? uspsScanZone(event.location) : null;
    if (!zone) return false;
    const misread = ECHO.test(event.description ?? '') ? HUALEI_ZONE : EASTERN;
    const [shown, status] = [minute(event.time!, misread), uspsStatus(event.description ?? '')];
    return events.some((other) => other !== event && platform(other) && other.location === event.location
      && other.written_at !== event.written_at && minute(other.time!, zone) === shown && minute(other.time!, misread) !== shown
      && uspsStatus(other.description ?? '') === status);
  };
  return events.some(copy) ? { ...result, events: events.filter((event) => !copy(event)) } : result;
}

/** The shared client's result with GOFO's rows on GOFO's clocks, and each UPS and USPS scan once. */
export const lingdongResult = (result: CarrierResult): CarrierResult =>
  withoutLingdongMisreadUspsCopies(withoutLingdongUpsCopies(dateHualeiGofoRows(dateHualeiDpdRows(result))));

// The line into the United States ends with GOFO, whose scans the tracker copies on GOFO's clocks, as JRT's does,
// with UPS, whose scans it copies in Chinese on UPS's wall clock, or with USPS, whose scans it writes on Beijing time,
// its label too, under a town, state and ZIP code, where GOFO's label comes without a place. A row in Chinese and then
// in English shows its English half, and UPS's row in Chinese UPS's English.
// The flight booked for the parcel, before it flies ("Expected flight on Nov. 19th"), and its expected landing once it
// flies are forecasts, not movements: notices on the stage of the scan before them. The shared reader leaves out a row of
// punctuation alone, which names nothing.
export const LINGDONG: HualeiTenant = { carrier: 'lingdong', provider: PROVIDER, origin: LINGDONG_ORIGIN, stage: lingdongStage, returnArrives: true,
  english: (_code, _wording, shown) => lingdongShown(shown), repeats: repeatsLingdongRow, ownNumber: /^SZLD\d{10}$/,
  rowBrand: hualeiDpdRow,
  clock: (row, rows) => hualeiGofoFranceClock(row) ?? hualeiBritishClock(row) ?? hualeiColissimoClock(row) ?? (isHualeiDpdScan(row, rows) || (!USPS_TOWN.test(row.location.trim())
    && (isHualeiUsPartnerRow(row.content, row.location) || isHualeiUpsRow(row.content) || UPS_TOWN.test(row.location.trim()))) ? 'wall' : hualeiGofoStationClock(row, rows) ?? 'platform'),
  notice: (_code, wording) => isLingdongFlightBooked(wording) || isLingdongArrivalForecast(wording) };

/** The track interface's reply, or null when it holds no row for the number. */
export function parseLingdongTrack(payload: unknown, number: string, readAt?: number): CarrierResult | null {
  const result = parseHualeiTrack(payload, number, LINGDONG, readAt);
  return result && lingdongResult(result);
}
export const parseLingdongPage = (html: string, number: string, readAt?: number): CarrierResult =>
  lingdongResult(parseHualeiPage(html, number, LINGDONG, readAt));
