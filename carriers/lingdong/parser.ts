import { DateTime } from 'luxon';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { comparablePlace } from '../../core/result/repeats.js';
import { countryTimeZone, isoTime } from '../../core/time/index.js';
import { dateHualeiGofoRows, hualeiGofoStationClock, isHualeiUpsRow, isHualeiUsPartnerRow } from '../gzyl/gofo-rows.js';
import { dateHualeiDpdRows, hualeiBritishClock, hualeiColissimoClock, hualeiGofoFranceClock, isHualeiDpdScan } from '../gzyl/europe-rows.js';
import { hualeiDpdRow, parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant, type HualeiZoneClock } from '../gzyl/hualei.js';
import { hualeiUspsMisreadClock, hualeiUspsWallClock, isEchoedRow, withoutHualeiUspsCopies } from '../gzyl/usps-rows.js';
import { isLingdongArrivalForecast, isLingdongFlightBooked, lingdongShown, lingdongStage, repeatsLingdongRow } from './status.js';

export const PROVIDER = 'Lingdong International';
export const LINGDONG_ORIGIN = 'http://tms.lingdong56.com:8082';

// UPS's scan at its town and state, as the tracker copies it in Chinese ("EXAMPLE TOWN,PA,US"). UPS's delivery comes in
// English under a place of that shape too, on Beijing time as its other English rows.
const UPS_TOWN = /^[^,]+,\s*[A-Z]{2},\s*US$/;
const isUpsChineseCopy = ({ content, location }: HualeiRow): boolean =>
  isHualeiUpsRow(content) || (/\p{Script=Han}/u.test(content) && UPS_TOWN.test(location.trim()));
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

/** The clock of a USPS scan that is not on Beijing time from its facility's zone: the rows the tracker echoes keep the facility's. */
const uspsClock = (row: HualeiRow, rows: readonly HualeiRow[]): HualeiZoneClock | null =>
  hualeiUspsWallClock(row, rows, ({ content }) => isEchoedRow(content)) ?? hualeiUspsMisreadClock(row, rows);

const TAKE_OFF = /航班已起飞|\bflight has taken off\b/i;
const LANDING = /航班抵达|^flight arrival\b/i;
const DESTUFFING = /拆板作业中|\bunder destuffing\b/i;
// No freighter flies from southern China to Europe or America in less.
const SHORTEST_FLIGHT_MS = 8 * 3_600_000;
const instantOf = (row: HualeiRow, zone = 'Asia/Shanghai'): number => isoTime(row.clock.trim().replace(' ', 'T'), zone)?.timestamp ?? NaN;

/**
 * The clock of the flight's landing, a row without a place: the destination's when the flight would last a few hours on
 * Beijing's, as the five hours to Spain it writes for some flights, and so is that of the unloading, which Beijing's would
 * put before the landing. The other landings, twelve hours or days after the departure, fit either and stay on Beijing's.
 */
function landingClock(row: HualeiRow, rows: readonly HualeiRow[], destination: string): HualeiZoneClock | null {
  const landing = LANDING.test(row.content) ? row : DESTUFFING.test(row.content) ? rows.find(({ content }) => LANDING.test(content)) : undefined;
  const zone = landing && !row.location.trim() ? countryTimeZone(destination) : null;
  if (!landing || !zone) return null;
  const flights = rows.filter(({ content }) => TAKE_OFF.test(content)).map((other) => instantOf(landing) - instantOf(other)).filter((lasted) => lasted > 0);
  if (!flights.length || Math.min(...flights) >= SHORTEST_FLIGHT_MS) return null;
  return row === landing || (instantOf(row) >= instantOf(landing) && instantOf(row) < instantOf(landing, zone)) ? { zone, basis: 'destination' } : null;
}

// Australia Post on the line to Australia, whose rows it copies on some parcels and whose late scans the line excuses.
const AUSTRALIA_POST_ROW = /\bAustralia Post\b|澳邮|^your consignment has been picked up$/i;
// Its approval of the shipment's data, before the flight.
const AUSTRALIA_POST_APPROVAL = /^shipping information approved by australia post$/i;
// The flight landed, the import clearance done or the goods in the warehouse after it: the export clearance opens with 国内,
// and a forecast of the landing with the flight.
const LANDED_ROW = /^(?:(?:航班)?已?落地|航班抵达|(?:货物)?(?:已?清关完成|已完成清关|已交仓))/;

/** Whether Australia Post can know a parcel the line flies to it: a row has it landed, or is Australia Post's own scan. */
const reachedAustraliaPost = ({ content }: HualeiRow): boolean => LANDED_ROW.test(content.trim())
  || (AUSTRALIA_POST_ROW.test(content.trim()) && !AUSTRALIA_POST_APPROVAL.test(content.trim()));

/** The shared client's result with GOFO's rows on GOFO's clocks, and each UPS and USPS scan once. */
export const lingdongResult = (result: CarrierResult): CarrierResult =>
  withoutHualeiUspsCopies(withoutLingdongUpsCopies(dateHualeiGofoRows(dateHualeiDpdRows(result))));

// The line into the United States ends with GOFO, whose scans the tracker copies on GOFO's clocks, as JRT's does,
// with UPS, whose scans it copies in Chinese on UPS's wall clock, or with USPS, whose scans it writes on Beijing time,
// its label too, under a town, state and ZIP code, where GOFO's label comes without a place. A row in Chinese and then
// in English shows its English half, and UPS's row in Chinese UPS's English.
// The flight booked for the parcel, before it flies ("Expected flight on Nov. 19th"), and its expected landing once it
// flies are forecasts, not movements: notices on the stage of the scan before them. The shared reader leaves out a row of
// punctuation alone, which names nothing.
export const LINGDONG: HualeiTenant = { carrier: 'lingdong', provider: PROVIDER, origin: LINGDONG_ORIGIN, stage: lingdongStage, returnArrives: true,
  english: (_code, _wording, shown) => lingdongShown(shown), repeats: repeatsLingdongRow, ownNumber: /^SZLD\d{10}$/,
  rowBrand: hualeiDpdRow, unlabelledPartners: ['australia-post'],
  // A consignment's shape is not Australia Post's alone, so a row has to be its.
  copiedPartner: { carrier: 'australia-post', copies: ({ content }) => AUSTRALIA_POST_ROW.test(content.trim()) },
  arrivalPartners: { carriers: ['australia-post'], arrived: reachedAustraliaPost },
  clock: (row, rows, destination) => uspsClock(row, rows) ?? landingClock(row, rows, destination) ?? hualeiGofoFranceClock(row) ?? hualeiBritishClock(row) ?? hualeiColissimoClock(row) ?? (isHualeiDpdScan(row, rows) || (!USPS_TOWN.test(row.location.trim())
    && (isHualeiUsPartnerRow(row.content, row.location) || isUpsChineseCopy(row))) ? 'wall' : hualeiGofoStationClock(row, rows) ?? 'platform'),
  notice: (_code, wording) => isLingdongFlightBooked(wording) || isLingdongArrivalForecast(wording) };

/** The track interface's reply, or null when it holds no row for the number. */
export function parseLingdongTrack(payload: unknown, number: string, readAt?: number): CarrierResult | null {
  const result = parseHualeiTrack(payload, number, LINGDONG, readAt);
  return result && lingdongResult(result);
}
export const parseLingdongPage = (html: string, number: string, readAt?: number): CarrierResult =>
  lingdongResult(parseHualeiPage(html, number, LINGDONG, readAt));
