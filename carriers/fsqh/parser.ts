import { usStateTimeZone } from '../../core/time/index.js';
import { isHualeiDhlGermanRow, isHualeiDhlRow } from '../gzyl/dhl-rows.js';
import { isHualeiAirAgentRow } from '../gzyl/europe-rows.js';
import { hualeiGofoStationClock, isHualeiUsPartnerRow, writtenBeforeUsScan } from '../gzyl/gofo-rows.js';
import type { HualeiRow, HualeiTenant, HualeiZoneClock } from '../gzyl/hualei.js';
import { hualeiUspsWallClock } from '../gzyl/usps-rows.js';
import { repeatsKunExpressRow, splitKunExpressRow } from '../kun-express/parser.js';
import { uspsPartnerZone } from '../usps/clock.js';
import { yweMappedStage } from '../ywe/status.js';
import { airportTimeZone } from '../../places/index.js';
import { mainZone } from '../../places/zones.js';
import { fsqhEnglish, fsqhStage, isFsqhNotice } from './status.js';

export const PROVIDER = 'FSQH';
export const FSQH_ORIGIN = 'http://www.fsqh.hailei2018.com:8082';

const CHINESE = /[一-鿿]/;
// A place written USPS's way, ending with the country or a ZIP code: "EXAMPLE TOWN, GA, US", "EXAMPLE TOWN, GA 30000",
// "EXAMPLE GA DISTRIBUTION CENTER, US". GOFO's rows name a town alone or with its state's code.
const USPS_PLACE = /,\s*(?:US|[A-Z]{2}\s+\d{5}(?:-\d{4})?)$/u;
const USPS = /\bUSPS\b/u;
const COUNTRY = /,\s*US$/u;

/** Whether a row is one copied from USPS: placed USPS's way, or naming USPS. */
const isUspsCopy = (content: string, location: string): boolean => USPS_PLACE.test(location.trim()) || USPS.test(content);

// A US partner's row that writes its place in brackets before the wording, its empty fields kept, and no place apart:
// "[Example Town,FL,,US] Shipping Order Created.".
const BRACKETED = /^\[([^\]]{1,120})\]\s*(\S[\s\S]*)$/u;

/**
 * A row that heads its wording with its place in brackets has the place taken out. A row copied from USPS is cut as
 * Kun Express cuts its copies: USPS's explanation after an arrow and the place's ZIP code go, and so does the country
 * after the place, so the copies of one scan read alike.
 */
export function splitFsqhRow(raw: string, place: string): { content: string; location: string } {
  const bracketed = place.trim() ? null : BRACKETED.exec(raw.trim());
  const content = bracketed ? bracketed[2]! : raw;
  const location = bracketed ? bracketed[1]!.split(',').map((part) => part.trim()).filter(Boolean).join(', ') : place;
  if (!isUspsCopy(content, location)) return { content, location };
  const parts = splitKunExpressRow(content, location);
  return { content: parts.content, location: parts.location.replace(COUNTRY, '') };
}

/** Whether a row is in China: placed in Chinese or at "CN", or worded in Chinese. */
const inChina = ({ content, location }: HualeiRow): boolean => {
  const place = location.trim();
  return place.toUpperCase() === 'CN' || CHINESE.test(place) || CHINESE.test(content);
};

/** The warehouse's receipt and departure, which the platform stamps as it writes them. */
const WAREHOUSE = new Set(['ARRIVAL', 'SHIPMENT']);

/**
 * Whether a record is on the line from the US warehouse: its warehouse's rows name a US state by its code ("NY"),
 * and no row is in China.
 */
function fromUsWarehouse(rows: readonly HualeiRow[]): boolean {
  const warehouse = rows.filter((row) => WAREHOUSE.has(row.code.trim()));
  return warehouse.length > 0 && !rows.some(inChina)
    && warehouse.every((row) => /^[A-Z]{2}$/.test(row.location.trim()) && usStateTimeZone(row.location) !== null);
}

/** Whether the platform stamped a row as it wrote it, its clock its writing's to the second. */
const stampedAsWritten = ({ clock, written }: HualeiRow): boolean => Boolean(written) && written!.trim() === clock.trim();

/** Whether a row is a US partner's that the platform wrote too soon after its clock for a US one. */
const isPlatformUsCopy = (row: HualeiRow): boolean =>
  (isHualeiUsPartnerRow(row.content, row.location) || isUspsCopy(row.content, row.location)) && !stampedAsWritten(row)
  && writtenBeforeUsScan(row.clock, row.written);

/**
 * The clock of a row copied from USPS, null for another row. The line from China copies USPS's scans with the digits of
 * the facility's own clock: read on Beijing's, they come fourteen hours before USPS's own reply gives them in Illinois
 * and Texas. Its copies of the label keep the clock of the service that made it, where USPS's number names that
 * service. A record without a row in China copies them on the platform's.
 */
function uspsClock(row: HualeiRow, rows: readonly HualeiRow[], lastMile: string): 'platform' | 'wall' | HualeiZoneClock | null {
  const copy = isUspsCopy(row.content, row.location);
  if (!rows.some(inChina)) return copy ? 'platform' : null;
  const label = uspsPartnerZone(lastMile, row.content.trim(), []);
  const own = label ? { zone: label, basis: 'carrier' as const } : hualeiUspsWallClock(row, rows, (other) => !inChina(other) && !stampedAsWritten(other)) ?? (copy ? 'wall' : null);
  return own && rows.some(isPlatformUsCopy) ? 'platform' : own;
}

// La Poste's scans, which the line to France copies in French without a place. Its label, which says the parcel will be
// "confié" to it, is not one: a tracker can write that row on its own clock.
const LA_POSTE_SCAN = /^votre (?:colis|colissimo|envoi) (?!.*\bconfié)/iu;
const LA_POSTE_CLOCK: HualeiZoneClock = { zone: 'Europe/Paris', basis: 'carrier' };

const DHL_ANNOUNCEMENT = /^the instruction data\b/i;
const DHL_CLOCK: HualeiZoneClock = { zone: 'Europe/Berlin', basis: 'carrier' };
/**
 * The clock of a row copied from DHL without a place, null for another row. DHL's own answer gives the same digits on
 * the clock of the country it scanned the parcel in: Germany's, and the destination's once the parcel is there. Its
 * announcement is no scan: like La Poste's label, it can be on the tracker's own clock.
 */
function dhlClock({ content, location }: HualeiRow, destination: string): HualeiZoneClock | null {
  if (location.trim() || !isHualeiDhlRow(content) || DHL_ANNOUNCEMENT.test(content.trim())) return null;
  const zone = isHualeiDhlGermanRow(content) || !/^[A-Z]{2}$/.test(destination) ? null : mainZone(destination);
  return zone ? { zone, basis: 'destination' } : DHL_CLOCK;
}

// The flight's landing in Europe, worded in Chinese at a country's code ("航班落地，清关中" at "NL").
const isLandingAbroad = ({ content, location }: HualeiRow): boolean => content.trim().startsWith('航班落地') && /^(?!CN$)[A-Z]{2}$/.test(location.trim());

const ORDER = /^shipping order created\.?$/i;
/** The clock of a US partner's order: its town's state's, which the copy of the row without its place shares. */
function orderClock(row: HualeiRow, rows: readonly HualeiRow[]): HualeiZoneClock | null {
  const split = ({ content, location }: HualeiRow) => splitFsqhRow(content, location);
  if (!ORDER.test(split(row).content.trim())) return null;
  for (const other of [row, ...rows]) {
    const { content, location } = split(other);
    const zone = other.clock === row.clock && ORDER.test(content.trim()) ? usStateTimeZone(location.split(',')[1]) : null;
    if (zone) return { zone, basis: 'carrier' };
  }
  return null;
}

// YWE's parcel number, whole, and a facility's receipt, a hub's naming its airport by code: "Parcel received by ORD01.".
const YWE_NUMBER = /^YWE\d{14}$/;
const YWE_RECEIPT = /^parcel received (?:by|in) (?:(?:in )?([a-z]{3})\d{2}\.?$)?/i;
/** Whether a row is a scan copied from YWE, which delivers the parcel in the United States: in YWE's words and without a place. */
const isYweCopy = (row: HualeiRow): boolean => !row.location.trim() && !stampedAsWritten(row)
  && !ORDER.test(row.content.trim()) && yweMappedStage(row.content) !== undefined;

/**
 * The clock of a row copied from YWE, null for another row. The line copies YWE's scans with the digits of the hub's own
 * clock, as YWE's own tracker gives them: at Chicago's hub, fourteen hours before the instant Beijing's clock would make
 * of them. Another scan is on the clock of the hub that took the parcel in before it, and keeps its digits alone when
 * that was a facility without a name, as the station that delivers is.
 */
function yweClock(row: HualeiRow, rows: readonly HualeiRow[], lastMile: string): 'platform' | 'wall' | HualeiZoneClock | null {
  if (!YWE_NUMBER.test(lastMile) || !isYweCopy(row)) return null;
  const copies = rows.filter(isYweCopy);
  if (copies.some(({ clock, written }) => writtenBeforeUsScan(clock, written))) return 'platform';
  let last: { clock: string; hub: string | undefined } | undefined;
  for (const { clock, content } of copies) {
    const receipt = YWE_RECEIPT.exec(content.trim());
    if (receipt && clock <= row.clock && (!last || clock > last.clock)) last = { clock, hub: receipt[1] };
  }
  const zone = last?.hub ? airportTimeZone(`${last.hub.toUpperCase()}, US`) : null;
  return zone ? { zone, basis: 'carrier' } : 'wall';
}

/** Whether a row is at an American airport's code one of whose rows the platform wrote too soon after its clock for a US one. */
const isPlatformAirportRow = ({ location }: HualeiRow, rows: readonly HualeiRow[], destination: string): boolean => destination === 'US'
  && /^[A-Z]{3}$/.test(location.trim()) && rows.some((other) => other.location.trim() === location.trim() && !stampedAsWritten(other)
    && writtenBeforeUsScan(other.clock, other.written));

/**
 * A row's clock. The line's rows in China, placed in Chinese, at "CN" or without a place, or worded
 * in Chinese, are on the platform's Beijing clock, and so is a row the platform stamped as it wrote
 * it, its clock its writing's to the second, as the warehouse's receipt and departure are, whatever
 * place they name. So is every row of the line from the US warehouse, which copies USPS's and GOFO's
 * scans on that clock: a scan USPS's explanation dates at 12:40 pm Eastern daylight time comes at
 * 00:40 the next day, its label's copies give the same minute to the second and to the minute, and
 * GOFO's hub scans and label come thirteen to sixteen hours after their place's clock. The rows other
 * lines copy from abroad, an airport, warehouse or hub named in English, keep that place's wall clock, and so does GOFO's label, unless the platform wrote a US
 * partner's row less than twelve hours after its clock: a record copies all of that partner's rows on one clock, so
 * they are all on the platform's. A GOFO row under a town alone is on its station's clock, and a round on that of the
 * station that sent it out. La Poste's scans keep La Poste's own French clock, though the line copies them without
 * a place, and so do DHL's (`dhlClock`). The air agent's rows abroad are on the platform's (`isHualeiAirAgentRow`). The landing in Europe the line
 * words in Chinese is on the clock of the country it names: on Beijing's, the flight from China would last
 * four hours. A US partner's order is on its town's clock: the line's own row of it, "Shipment information received",
 * gives the same instant to the second on Beijing's. YWE's scans are on its hub's clock (`yweClock`).
 */
function fsqhClock(row: HualeiRow, rows: readonly HualeiRow[], destination: string, lastMile: string): 'platform' | 'wall' | HualeiZoneClock {
  const { content, location } = row;
  const order = orderClock(row, rows);
  if (order) return order;
  if (stampedAsWritten(row)) return 'platform';
  if (fromUsWarehouse(rows)) return 'platform';
  const partner = uspsClock(row, rows, lastMile) ?? yweClock(row, rows, lastMile);
  if (partner) return partner;
  if (isHualeiUsPartnerRow(content, location)) return rows.some(isPlatformUsCopy) ? 'platform' : 'wall';
  const gofo = hualeiGofoStationClock(row, rows);
  if (gofo) return rows.some(isPlatformUsCopy) ? 'platform' : gofo;
  if (!location.trim() && LA_POSTE_SCAN.test(content.trim())) return LA_POSTE_CLOCK;
  const dhl = dhlClock(row, destination);
  if (dhl) return dhl;
  if (isLandingAbroad(row)) return 'wall';
  return !location.trim() || inChina(row) || isHualeiAirAgentRow(row) || isPlatformAirportRow(row, rows, destination) ? 'platform' : 'wall';
}

/**
 * FSQH's own tenant of the Hualei platform. A record holds the delivery carrier's number in its
 * transfer field without a channel: GOFO's, USPS's or YWE's on the line to the United States, GOFO's or USPS's on the one
 * from its US warehouse, Royal Mail's on the line to Britain, La Poste's or DHL's on the lines into Europe, each
 * claimed whole by its own rule. The
 * tracker can copy one USPS scan more than once in a minute, to the second and to the minute: it counts once.
 */
export const FSQH: HualeiTenant = {
  carrier: 'fsqh', provider: PROVIDER, origin: FSQH_ORIGIN, stage: fsqhStage, english: fsqhEnglish, split: splitFsqhRow,
  ownNumber: /^QH\d{12}FS$/, unlabelledPartners: ['gofo', 'usps', 'ywe', 'royal-mail', 'la-poste', 'dhl'], clock: fsqhClock,
  repeats: (wording, other) => wording === other || repeatsKunExpressRow(wording, other),
  notice: (_code, wording) => isFsqhNotice(wording),
};
