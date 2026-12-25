import { countryTimeZone, regionHasTown, townKey } from '../../core/time/index.js';

/**
 * CTT's clocks. CTT dates a scan with the wall clock of the place it happened
 * and writes it with a Z: its tracker is an OutSystems app, whose DateTime
 * values travel as UTC strings, and its page shows the digits as they are
 * whatever the viewer's zone. UPU's tracking has the same wall clocks for
 * CTT's posting and dispatch, and 17TRACK reads them on Lisbon's clock
 * (checked 2026-10-10). The destination post's scans keep its own wall clock:
 * an Italian delivery comes at the Italian office's time. So do the origin
 * post's scans of mail from abroad.
 */

/** A UPU office of exchange leading a location: "PTLISA - (OUTRO) LISBOA". */
const OFFICE = /^([A-Z]{2})[A-Z0-9]{4}(?=\s+-\s)/;
/** CTT's own sites: a sorting centre, also written C.O., a delivery centre (CDP), a shop or a postal point. */
const CTT_SITE = /\b(?:CTT|CDP|centro operacional|centro de distribui[cç][aã]o)\b|\bC\.O\.(?!\S)/i;
/** A town and its country, as CTT places the scans of an express network that carries the parcel abroad: "EXAMPLE - DE". */
const TOWN_COUNTRY = /^([\p{L} .'-]+) - ([A-Z]{2})$/u;
/** A Portuguese postcode; 9500 to 9999 are the Azores. */
const POSTCODE = /(?<!\d)(\d{4})(?:-\d{3})?(?!\d)/;

/**
 * The clock of a scan in Portugal: the Azores keep one an hour behind the
 * mainland and Madeira. A location names them by postcode or by a town only
 * the islands have.
 */
export function portugalZone(location: string): string {
  const postcode = POSTCODE.exec(location)?.[1];
  if (postcode) return Number(postcode) >= 9500 ? 'Atlantic/Azores' : 'Europe/Lisbon';
  const town = location.replace(OFFICE, '').replace(/\([^)]*\)/g, ' ').replace(/^[\s\d-]+/, '')
    .replace(/\b(?:loja|ponto|centro operacional|CTT|CDP)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  return town && regionHasTown('PT-20', town) ? 'Atlantic/Azores' : 'Europe/Lisbon';
}

/**
 * One of CTT Express's agencies in Spain, as CTT names it on a parcel CTT
 * Express hands over: a six-digit code starting 00, like every code in CTT
 * Express's agency list, and its kind ("009999 - (PL) CENTRO DE TRATAMIENTO
 * ADUANERO"). CTT gives such a scan Madrid's wall clock: CTT Express's own
 * tracker dates the same arrival 17:12:27.063Z where CTT shows 19:12:27.
 */
const CTT_EXPRESS_AGENCY = /^00\d{4}\s+-\s+\(/;
/**
 * The kind CTT gives CTT Express's centres, even when their name starts C.O.: "009999 - (PL) C.O.
 * EXAMPLE" is one of CTT Express's operations centres in Spain, not one of CTT's. CTT Express's own
 * tracker dates such a scan an hour before the digits CTT shows in winter, to the second.
 */
const CTT_EXPRESS_CENTRE = /^00\d{4}\s+-\s+\(PL\)/;
/**
 * One of CTT's own operations centres in Portugal under that kind, CO without stops before its
 * town: "009999 - (PL) CO EXAMPLE". Its scans keep Portugal's clock. CTT Express's own tracker
 * dates the round and the delivery at such a centre at CTT's digits in winter, to the second, and
 * CTT's arrival under the centre's own name comes a minute and a half before CTT's under this one.
 */
const CTT_CENTRE_UNDER_EXPRESS = /^00\d{4}\s+-\s+\(PL\)\s*CO\s+/;

/**
 * Spain's provincial capitals and its two autonomous cities, which CTT names bare, without a
 * code, on the scans of CTT Express's network: the shipment record CTT Express sends it,
 * CTT Express's hand-over and a delivery round in Spain. Such a scan keeps the town's wall
 * clock: CTT Express's own tracker dates the shipment record an hour before CTT's digits for
 * Barcelona in winter and two hours for Madrid in summer, to the second, and its dispatch the
 * same hour before CTT's arrival at Barcelona.
 */
const SPANISH_CAPITALS = new Set([
  'A Coruña', 'La Coruña', 'Albacete', 'Alicante', 'Alacant', 'Almería', 'Ávila', 'Badajoz', 'Barcelona', 'Bilbao',
  'Burgos', 'Cáceres', 'Cádiz', 'Castellón', 'Castellón de la Plana', 'Castelló', 'Ciudad Real', 'Córdoba', 'Cuenca',
  'Girona', 'Gerona', 'Granada', 'Guadalajara', 'Huelva', 'Huesca', 'Jaén', 'León', 'Lleida', 'Lérida', 'Logroño',
  'Lugo', 'Madrid', 'Málaga', 'Murcia', 'Ourense', 'Orense', 'Oviedo', 'Palencia', 'Palma', 'Palma de Mallorca',
  'Pamplona', 'Iruña', 'Pontevedra', 'Salamanca', 'San Sebastián', 'Donostia', 'Santander', 'Segovia', 'Sevilla',
  'Soria', 'Tarragona', 'Teruel', 'Toledo', 'Valencia', 'València', 'Valladolid', 'Vitoria', 'Vitoria-Gasteiz',
  'Zamora', 'Zaragoza', 'Ceuta', 'Melilla',
].map(townKey));
/**
 * Towns that are no capital but hold a CTT Express hub, named bare the same way: Alcantarilla, by
 * Murcia. CTT Express's own tracker dates the shipment record there an hour before CTT's digits in
 * winter, to the second. Portugal's town is spelt Alcantarilha.
 */
const CTT_EXPRESS_HUB_TOWNS = new Set(['Alcantarilla'].map(townKey));
/** The Canary Islands' two capitals, an hour behind the mainland. */
const CANARY_CAPITALS = new Set(['Las Palmas', 'Las Palmas de Gran Canaria', 'Santa Cruz de Tenerife'].map(townKey));

/**
 * The clock of a Spanish provincial capital or hub town a location names bare, unless the parcel's
 * `countries` include one besides Spain and Portugal, where a town of that name may lie.
 */
function spanishTownZone(location: string, countries: readonly (string | null)[]): string | null {
  if (countries.some((country) => country && country !== 'ES' && country !== 'PT')) return null;
  const town = townKey(location);
  if (!town || !/^[\p{L} .'-]+$/u.test(location.trim())) return null;
  if (CANARY_CAPITALS.has(town)) return 'Atlantic/Canary';
  return SPANISH_CAPITALS.has(town) || CTT_EXPRESS_HUB_TOWNS.has(town) ? 'Europe/Madrid' : null;
}

/** Whether a location names one of CTT Express's agencies, not one of CTT's own sites. */
export function isCttExpressAgency(location: string): boolean {
  if (CTT_CENTRE_UNDER_EXPRESS.test(location)) return false;
  return CTT_EXPRESS_CENTRE.test(location) || (CTT_EXPRESS_AGENCY.test(location) && !CTT_SITE.test(location));
}

/** The zone of a CTT Express agency, or of a bare Spanish capital or hub town, on this route. */
export function agencyZone(location: string, countries: readonly (string | null)[]): string | null {
  return isCttExpressAgency(location) ? 'Europe/Madrid' : spanishTownZone(location, countries);
}

/** The closest CTT Express arrival up to a minute after the blank-place intake supplies its zone. */
export function agencyIntake(at: number, scans: readonly { at: number; zone: string | null }[]): string | null {
  let nearest = 60_001, zone: string | null = null;
  for (const scan of scans) {
    const gap = scan.at - at;
    if (!scan.zone || !(gap >= 0 && gap <= 60_000)) continue;
    if (gap < nearest) { nearest = gap; zone = scan.zone; }
    else if (gap === nearest && zone !== scan.zone) zone = null;
  }
  return zone;
}

/** The clock of a location that ends with its town's country, unless it is one of CTT's own sites. */
function townCountryZone(location: string): string | null {
  const [, town, country] = CTT_SITE.test(location) ? [] : TOWN_COUNTRY.exec(location) ?? [];
  if (!town || !country) return null;
  return country === 'PT' ? portugalZone(town) : countryTimeZone(country);
}

/** The country of the office of exchange leading a location, if one does. */
export function officeCountry(location: string): string | null {
  return OFFICE.exec(location)?.[1] ?? null;
}

/**
 * The clock a CTT scan's location itself names: the country of the office of
 * exchange leading it, when that is Portugal or one of `countries` (the
 * parcel's), the country after its town, Madrid's for one of CTT Express's agencies, a Spanish provincial
 * capital's or hub town's, else Portugal's for one of CTT's own sites. Null when the location
 * does not say. Providers' copies of CTT's scans keep CTT's digits, so they take
 * the same clocks.
 */
export function cttSiteZone(location: string, countries: readonly (string | null)[]): string | null {
  const office = officeCountry(location);
  if (office === 'PT' || (office && countries.includes(office))) {
    return office === 'PT' ? portugalZone(location) : countryTimeZone(office);
  }
  const named = townCountryZone(location);
  if (named) return named;
  if (isCttExpressAgency(location)) return 'Europe/Madrid';
  if (CTT_CENTRE_UNDER_EXPRESS.test(location)) return portugalZone(location.replace(CTT_CENTRE_UNDER_EXPRESS, ''));
  return spanishTownZone(location, countries) ?? (CTT_SITE.test(location) ? portugalZone(location) : null);
}
