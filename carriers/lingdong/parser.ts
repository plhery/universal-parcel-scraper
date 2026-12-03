import { DateTime } from 'luxon';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { comparablePlace } from '../../core/result/repeats.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { dateHualeiGofoRows, isHualeiUpsRow, isHualeiUsPartnerRow } from '../gzyl/gofo-rows.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiTenant } from '../gzyl/hualei.js';
import { isLingdongArrivalForecast, isLingdongFlightBooked, lingdongShown, lingdongStage } from './status.js';

export const PROVIDER = 'Lingdong International';
export const LINGDONG_ORIGIN = 'http://tms.lingdong56.com:8082';

/**
 * The tracker can list a delivery partner's scan twice at one clock and place: its headline alone
 * and with the partner's sentence after a comma ("In transito" and "In transito, la spedizione è in
 * transito"), or after the partner's category ("Arrived at Facility" and "On the Way, Arrived at
 * Facility"). The headline alone is that scan again when both give one stage; the fuller row stays.
 */
export function repeatsLingdongRow(wording: string, other: string): boolean {
  const [headline, fuller] = [normalizeStatusWording(wording), normalizeStatusWording(other)];
  const stage = lingdongStage(null, headline);
  return (fuller.startsWith(`${headline}, `) || fuller.endsWith(`, ${headline}`)) && stage !== undefined && lingdongStage(null, fuller) === stage;
}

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

// The line into the United States ends with GOFO, whose scans the tracker copies on GOFO's clocks, as JRT's does,
// or with UPS, whose scans it copies in Chinese on UPS's wall clock. A row in Chinese and then in English shows its English
// half, and UPS's row in Chinese UPS's English.
// The flight booked for the parcel, before it flies ("Expected flight on Nov. 19th"), and its expected landing once it
// flies are forecasts, not movements: notices on the stage of the scan before them. The shared reader leaves out a row of
// punctuation alone, which names nothing.
export const LINGDONG: HualeiTenant = { carrier: 'lingdong', provider: PROVIDER, origin: LINGDONG_ORIGIN, stage: lingdongStage,
  english: (_code, _wording, shown) => lingdongShown(shown), repeats: repeatsLingdongRow, ownNumber: /^SZLD\d{10}$/,
  clock: ({ content, location }) => (isHualeiUsPartnerRow(content, location) || isHualeiUpsRow(content) || UPS_TOWN.test(location.trim())
    ? 'wall' : 'platform'),
  notice: (_code, wording) => isLingdongFlightBooked(wording) || isLingdongArrivalForecast(wording) };

/** The track interface's reply, or null when it holds no row for the number. */
export function parseLingdongTrack(payload: unknown, number: string, readAt?: number): CarrierResult | null {
  const result = parseHualeiTrack(payload, number, LINGDONG, readAt);
  return result && withoutLingdongUpsCopies(dateHualeiGofoRows(result));
}
export const parseLingdongPage = (html: string, number: string, readAt?: number): CarrierResult =>
  withoutLingdongUpsCopies(dateHualeiGofoRows(parseHualeiPage(html, number, LINGDONG, readAt)));
