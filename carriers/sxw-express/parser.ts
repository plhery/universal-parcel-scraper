import { countryCode, countryTimeZone } from '../../core/time/index.js';
import { airportTimeZone, locatePlace, placeTimeZone } from '../../places/index.js';
import { countryZones, mainZone } from '../../places/zones.js';
import { gofoScanZone } from '../gofo/clock.js';
import { GOFO_CLOCK_ZONE } from '../gofo/parser.js';
import { DHL_PAKET_ROW, DHL_PAKET_ZONE } from '../dhl/paket-rows.js';
import { isDpdPlWording, relaysDpdPl } from '../dpd-pl/status.js';
import { HUALEI_ZONE, type HualeiOffsetClock, type HualeiRow, type HualeiTenant, type HualeiZoneClock } from '../gzyl/hualei.js';
import { jAndTAuRelayedStage, relaysJAndTAu } from '../j-and-t-au/status.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { sxwEnglish, sxwStage } from './status.js';

export const PROVIDER = 'SXW Express';
export const SXW_ORIGIN = 'http://www.sxwexpress.cn:8082';

// Australia Post's rows, which SXW copies with the suburb and its state alone.
const AUSTRALIAN_STATE = /(?:^|[\s,])(?:ACT|NSW|NT|QLD|SA|TAS|VIC|WA)(?:\s+\d{4})?$/;
// SXW copies them on the clock of Australia's east coast wherever the suburb lies: its copy of a
// Queensland row reads an hour later than Australia Post's own, a Victorian row the same.
const AUSTRALIA_POST_CLOCK: HualeiZoneClock = { zone: mainZone('AU') ?? 'Australia/Sydney', basis: 'destination' };

/** A row SXW copies from Australia Post: a suburb and its state that the gazetteer places in Australia. */
const australiaPost = (place: string): boolean => AUSTRALIAN_STATE.test(place) && locatePlace(place)?.country === 'AU';

/**
 * A row placed abroad: its place ends in the code of a country other than China ("…, GB", "AU"), is
 * an airport outside China named by its code alone, as the line's landing ("MEL"), or is an
 * Australian suburb and its state, as Australia Post's rows name them.
 */
function abroad(location: string): boolean {
  const place = location.trim();
  const code = /(?:^|[\s,])([A-Z]{2})$/.exec(place)?.[1];
  if (code && code !== 'CN' && countryCode(code) === code) return true;
  if (/^[A-Z]{3}$/.test(place)) {
    const zone = airportTimeZone(place);
    return zone !== null && !countryZones('CN').includes(zone);
  }
  return australiaPost(place);
}

/**
 * The line's order row, which SXW places by the destination's code alone ("ES", "CA") as the shipment's data
 * comes in: not the parcel abroad, as a scan placed by that code alone is. Ecoscooting's own copy of it in Spain
 * falls on its Beijing clock, as the Spanish rows after it do.
 */
const orderRow = (row: HualeiRow): boolean => /^[A-Z]{2}$/.test(row.location.trim())
  && sxwStage(row.code || null, normalizeStatusWording(row.content)) === 'registered';

/**
 * The clock of a row SXW copies from abroad, as a universal provider relays it under SXW's name. SXW
 * gives it at the place's wall clock, as `sxwClock` reads its own tracker, and ParcelsApp has SXW's
 * digits: on SXW's catalog zone, Beijing's, Royal Mail's acceptance at a mail centre came eight hours
 * early. The zone of the town, region or airport its place names, Australia's east coast for Australia
 * Post's suburb-and-state rows, or the country's when it keeps one clock; null keeps the wall clock in a
 * country of several. Undefined for SXW's own rows: in China, with no place, or at a place the gazetteer
 * does not find.
 */
export function sxwAbroadZone(location: string, destination: string | null): string | null | undefined {
  const place = location.trim();
  if (!place) return undefined;
  if (australiaPost(place)) return AUSTRALIA_POST_CLOCK.zone;
  if (/^[A-Z]{3}$/.test(place)) {
    const zone = airportTimeZone(place);
    return zone && !countryZones('CN').includes(zone) ? zone : undefined;
  }
  const bound = countryCode(destination);
  const found = locatePlace(place, { countries: bound ? [bound] : [], carriers: ['sxw-express'] });
  if (!found || ['CN', 'HK', 'MO'].includes(found.country)) return undefined;
  return found.precision === 'country' && !found.region ? countryTimeZone(found.country) : placeTimeZone(found);
}

// GOFO's rows in the United States, from its regional hub's on: SXW takes GOFO's Pacific clocks for Eastern ones
// before writing them on Beijing's, so its copies come three hours before GOFO's own scans, at Carteret, Charlotte
// and Miami as on a row with no place. They are dated on GOFO's clock and shown on the station's, as GOFO's are.
const GOFO_ROW = /\bGOFO\b/;
const gofoClock = (row: HualeiRow): HualeiZoneClock => ({
  zone: gofoScanZone(row.location, row.content) ?? GOFO_CLOCK_ZONE, basis: 'carrier', misread: { zone: GOFO_CLOCK_ZONE, as: 'America/New_York' },
});

// GOFO Canada's rows, placed by a town and its province: SXW writes each at the wall clock of the zone GOFO names for
// the scan, unconverted, on a calendar that still keeps British Columbia on Pacific time. Its copies of a parcel's hub,
// station, round and delivery there came an hour before GOFO Canada's own scans on Vancouver's clock, which has stayed
// on UTC-7 since BC ended its clock changes, and its copy of a scan GOFO put on Denver's clock at the same hub at
// Denver's minute. A row is dated on Pacific time in British Columbia, on its station's zone elsewhere, and shown on
// the station's zone, as GOFO Canada's adapter shows it.
const CANADIAN_PROVINCE = /,\s*(?:alberta|british columbia|manitoba|new brunswick|newfoundland and labrador|nova scotia|ontario|prince edward island|qu[eé]bec|saskatchewan|northwest territories|nunavut|yukon)$/i;
function canadianZone(location: string): string | null {
  const place = location.trim();
  if (!CANADIAN_PROVINCE.test(place)) return null;
  const found = locatePlace(place, { countries: ['CA'], carriers: ['sxw-express'] });
  return found?.country === 'CA' ? placeTimeZone(found) : null;
}
const canadianClock = (zone: string): HualeiZoneClock => ({
  zone, basis: 'carrier', misread: { zone: zone === 'America/Vancouver' ? GOFO_CLOCK_ZONE : zone, as: HUALEI_ZONE },
});

// J&T Express Australia's rows, which SXW copies without a place on the platform's Beijing clock, as it writes its own:
// read on the destination's clock, its copies came three hours before J&T's own scans. A history relays them when one
// row is in J&T Australia's own words (`relaysJAndTAu`), not only in a sentence other carriers write too.
const jAndTAuRow = (row: HualeiRow): boolean => !row.location.trim() && jAndTAuRelayedStage(row.content) !== undefined;

// DPD Poland's rows, which SXW copies in DPD Poland's English on Beijing's clock, some at its depot's airport code: read on
// the destination's clock from the first of those on, its copies came seven hours after DPD Poland's own scans, and the round
// after the delivery. A history relays them when one row is in words only DPD Poland writes (`relaysDpdPl`).

// Hermes Germany's rows, placed at its sites ("LC, Graben, DE", "ZSB, Isny, DE"), are on Beijing's clock: its copies of the
// sorting, the depot's hand-over and the delivery came seven hours after Hermes's own, after the platform wrote them down.
const HERMES_SITE = /^(?:LC|ZSB), .+, DE$/;

// Aramex New Zealand's customs notices, which it writes while the parcel is still in China, are at the wall clock of the town SXW
// places them at: "Auckland" New Zealand's, "AU Auckland" Australia's east coast's. Beijing's put them three to five hours after
// Aramex's own, to the second. The parcel isn't abroad yet, so the line's rows after them stay on Beijing's clock.
const ARAMEX_NZ_NOTICE = /^Your parcel has been (?:electronically submitted to New Zealand Customs|lodged and is awaiting customs clearance)\b/i;
const ARAMEX_NZ_CLOCKS: Readonly<Record<string, HualeiZoneClock>> = {
  AUCKLAND: { zone: mainZone('NZ') ?? 'Pacific/Auckland', basis: 'carrier' },
  'AU AUCKLAND': { zone: mainZone('AU') ?? 'Australia/Sydney', basis: 'carrier' },
};

// DHL Paket's rows, which SXW copies in DHL's English for a parcel to Germany, are on DHL's wall clock, Germany's: read
// so, its parcel centres', delivery base's, round's and delivery's rows fall on DHL's own scans of the same steps, which
// Beijing's clock put seven hours earlier. From DHL's first scan in a parcel centre on, every row is DHL's; before it, the
// rows without a place in DHL's own words, its notice of the sender's data ahead of the line's flight. The line whose
// parcels pass a "Sorting Centre" in Shenzhen writes DHL's rows on Beijing's clock: Lianyu International's tracker has the
// same line's, whose load for the round and whose round come in the morning only when read so.
const DHL_PAKET_CLOCK: HualeiZoneClock = { zone: DHL_PAKET_ZONE, basis: 'carrier' };
const DHL_PAKET_SCAN = /^The shipment (?:has been processed in the parcel center of origin|arrived in the region of recipient)\b/;
const SORTING_CENTRE_LINE = /^Parcel (?:received|processed) at \S.* Sorting Centre\.?$/;

// The same line writes Royal Mail's receipt at a mail centre ("Example MC") on Beijing's clock too, which gives
// Royal Mail's own second: the UK's put it eight hours late. Its other rows at a mail centre are on the UK's.
const ROYAL_MAIL_RECEIPT = /^Shipment received in depot\.?$/i;
const royalMailReceipt = (row: HualeiRow): boolean => ROYAL_MAIL_RECEIPT.test(row.content.trim()) && /\sMC$/.test(row.location.trim());

// Swiss Post's rows, which SXW copies without a place, its notice of the posting before the line's flight, are at Swiss
// Post's wall clock: Beijing's clock put them seven hours before Swiss Post's own scans of the same words.
const SWISS_POST_CLOCK: HualeiZoneClock = { zone: mainZone('CH') ?? 'Europe/Zurich', basis: 'carrier' };
const SWISS_POST_ROW = /^(?:Time at which your consignment was mailed|Arrival in destination country|Completion of customs clearance process|Sorting - forwarding)$/i;

// PostNord's rows in Sweden, in its words for a shipment item on a parcel to Sweden or at one of its letter terminals, are
// at PostNord's wall clock: on Beijing's clock they came seven hours before PostNord's own scans, to the second. Its rows
// in Denmark are on Beijing's.
const SWEDEN_CLOCK: HualeiZoneClock = { zone: mainZone('SE') ?? 'Europe/Stockholm', basis: 'carrier' };
const postnordSweden = (row: HualeiRow, destination: string): boolean => /\bBREVTERMINAL$/i.test(row.location.trim())
  || (destination === 'SE' && /^The shipment item\b/i.test(row.content.trim()));

// Early Bird's rows in Sweden, from its hand-over on, are at its wall clock too: on Beijing's they came seven hours before
// Early Bird's own scans, to the second. No channel names Early Bird, and its number is one other Nordic carriers take as
// well: the row that takes the parcel in names it.
const EARLY_BIRD_HANDOVER = /^Early Bird has received your package\b/i;
const earlyBirdRow = (content: string): string | undefined => (EARLY_BIRD_HANDOVER.test(content.trim()) ? 'Early Bird' : undefined);

// CNE's rows at an airport abroad, which it names in full ("Doha Hamad International Airport", "Schiphol International Airport -
// Netherlands"), are at that airport's wall clock: Beijing's put the flight from Hong Kong to Doha at four hours and the one
// from there to Amsterdam or Zurich at under five. Only these rows: the parcel can still be in transit.
const AIRPORT_NAMED = /\bAirport\b/i;
const airportAbroad = (place: string): boolean => {
  const found = AIRPORT_NAMED.test(place) ? locatePlace(place, { carriers: ['sxw-express'] }) : null;
  return found?.precision === 'city' && !['CN', 'HK', 'MO'].includes(found.country);
};

// Emile's waybill row in Canada, which SXW places at "CA" while the parcel is still in China, keeps Emile's UTC digits: on
// Beijing's clock it came eight hours before Emile's own row of it, ahead of the scan at the sorting centre it follows by a minute.
const EMILE_WAYBILL: HualeiOffsetClock = { offset: '+00:00' };
const EMILE_WAYBILL_ROW = /^Waybill Generated for\b/i;

const arrivals = new WeakMap<readonly HualeiRow[], { abroad: string | null; gofo: string | null; canada: string | null; dhl: string | null; earlyBird: string | null; sortingCentre: boolean; jAndTAu: boolean; dpdPl: boolean }>();
const earliest = (rows: readonly HualeiRow[], test: (row: HualeiRow) => boolean) => rows.filter(test).map((row) => row.clock).sort()[0] ?? null;

/** The zone of the earliest row from GOFO's first on that a Canadian station places, if any. */
function canadianStation(rows: readonly HualeiRow[], gofo: string | null): string | null {
  return gofo === null ? null : rows.filter((row) => row.clock >= gofo).map((row) => ({ clock: row.clock, zone: canadianZone(row.location) }))
    .filter((row) => row.zone).sort((a, b) => a.clock.localeCompare(b.clock))[0]?.zone ?? null;
}

/**
 * The partner abroad gives its rows on the destination's wall clock, and SXW
 * copies the delivery carrier's rows after them the same way: from the
 * earliest row placed abroad on, a row keeps its wall clock. Read on Beijing's
 * clock, an Australian row would come before the platform wrote it, and Royal
 * Mail dates the acceptance SXW copies at that wall clock in the UK. Australia
 * Post's rows are on Australia's east coast clock, whatever their place. GOFO's
 * rows, from the first that names GOFO on, are on GOFO's clock; GOFO Canada's
 * on the station's. DHL Paket's rows, from its first parcel centre's on, are on
 * Germany's with its notices before, Swiss Post's rows without a place on
 * Switzerland's and PostNord's and Early Bird's rows in Sweden on Sweden's; Emile's
 * waybill row is in UTC. A row at an airport abroad named in full keeps its wall clock before the
 * parcel has arrived too. J&T Express Australia's, DPD Poland's and Hermes
 * Germany's rows stay on Beijing's, and so does Royal Mail's receipt at a mail
 * centre on the line that passes a Sorting Centre in Shenzhen.
 */
function sxwClock(row: HualeiRow, rows: readonly HualeiRow[], destination: string): 'platform' | 'wall' | HualeiZoneClock | HualeiOffsetClock {
  if (!arrivals.has(rows)) {
    const gofo = earliest(rows, (other) => GOFO_ROW.test(other.content));
    arrivals.set(rows, { abroad: earliest(rows, (other) => abroad(other.location) && !orderRow(other) && !HERMES_SITE.test(other.location.trim())), gofo, canada: canadianStation(rows, gofo),
      dhl: earliest(rows, (other) => DHL_PAKET_SCAN.test(other.content.trim())), earlyBird: earliest(rows, (other) => earlyBirdRow(other.content) !== undefined),
      sortingCentre: rows.some((other) => SORTING_CENTRE_LINE.test(other.content.trim())), jAndTAu: relaysJAndTAu(rows.map((other) => other.content)),
      dpdPl: relaysDpdPl(rows.map((other) => other.content)) });
  }
  if (HERMES_SITE.test(row.location.trim())) return 'platform';
  if (!row.location.trim() && SWISS_POST_ROW.test(row.content.trim())) return SWISS_POST_CLOCK;
  if (postnordSweden(row, destination)) return SWEDEN_CLOCK;
  if (row.location.trim() === 'CA' && EMILE_WAYBILL_ROW.test(row.content.trim())) return EMILE_WAYBILL;
  const arrival = arrivals.get(rows)!;
  if (arrival.earlyBird && row.clock >= arrival.earlyBird) return SWEDEN_CLOCK;
  if (!row.location.trim() && DHL_PAKET_ROW.test(row.content.trim())) return arrival.sortingCentre ? 'platform' : DHL_PAKET_CLOCK;
  if (arrival.gofo && row.clock >= arrival.gofo) {
    return arrival.canada ? canadianClock(canadianZone(row.location) ?? arrival.canada) : gofoClock(row);
  }
  if (arrival.dhl && row.clock >= arrival.dhl) return arrival.sortingCentre ? 'platform' : DHL_PAKET_CLOCK;
  const notice = ARAMEX_NZ_NOTICE.test(row.content.trim()) ? ARAMEX_NZ_CLOCKS[row.location.trim().toUpperCase()] : undefined;
  if (notice) return notice;
  if (airportAbroad(row.location.trim())) return 'wall';
  if (!arrival.abroad || row.clock < arrival.abroad || (arrival.jAndTAu && jAndTAuRow(row))
    || (arrival.dpdPl && isDpdPlWording(row.content)) || (arrival.sortingCentre && royalMailReceipt(row))) return 'platform';
  return australiaPost(row.location.trim()) ? AUSTRALIA_POST_CLOCK : 'wall';
}

/** Whether a row places the parcel outside China: by its place's code, airport or suburb (`abroad`), or the gazetteer's. */
function landed(row: HualeiRow): boolean {
  const place = row.location.trim();
  if (!place || orderRow(row)) return false;
  if (abroad(place)) return true;
  const country = locatePlace(place, { carriers: ['sxw-express'] })?.country;
  return country !== undefined && !['CN', 'HK', 'MO'].includes(country);
}

/**
 * SXW Express's own tenant of the Hualei platform. Its waybills open with SXW; the
 * tracking number a record holds beside one is the delivery carrier's, GOFO's in
 * the United States, which the tracker names no channel for. Aramex New Zealand
 * knows a parcel from its customs clearance on, whose rows SXW copies: its number
 * is passed on once a row places the parcel abroad.
 */
export const SXW: HualeiTenant = {
  carrier: 'sxw-express', provider: PROVIDER, origin: SXW_ORIGIN, stage: sxwStage, english: sxwEnglish,
  ownNumber: /^SXW\d{12}$/, unlabelledPartners: ['gofo'], rowBrand: earlyBirdRow, clock: sxwClock,
  arrivalPartners: { carriers: ['aramex-nz'], arrived: landed },
};
