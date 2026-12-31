/**
 * The town a collection point is in, by the address the carrier gives for it: "Tabac Exemple\n1
 * Rue Exemple\n63300 THIERS" is in Thiers. A scan that hands a parcel to a point often names the
 * depot it left, or the country alone, while the point's own address says where it now is.
 *
 * Only a town that is certain is given: the one of its name that is where the address's postcode is, or, without a
 * postcode, the only one of its name in the likeliest country, and no other likely country may have one too. Where the
 * gazetteer has not every village, a small town can have a namesake that it lacks, and is not given. index.ts exports it
 * with the gazetteer it reads.
 */
import { countryCode } from '../core/time/index.js';
import type { EventPlace, PlaceHints } from './index.js';
import { nameKey } from './names.mjs';
import areaList from './postcode-areas.json' with { type: 'json' };

/** A town of the gazetteer, and how many thousand people live there. */
export interface NamedTown extends EventPlace {
  thousands: number;
}

export interface Gazetteer {
  /** Every town of a country that goes by exactly this name, its spelling aside. */
  townsNamed: (name: string, country: string) => NamedTown[];
  locatePlace: (location: string, hints?: PlaceHints) => EventPlace | null;
}

/** How many digits a country's postcodes have. */
const POSTCODE_DIGITS: Record<string, number> = {
  AT: 4, BE: 4, BG: 4, CH: 4, CY: 4, DK: 4, HU: 4, LI: 4, LU: 4, LV: 4, NL: 4, NO: 4, SI: 4,
  CZ: 5, DE: 5, EE: 5, ES: 5, FI: 5, FR: 5, GR: 5, HR: 5, IT: 5, LT: 5, PL: 5, RS: 5, SE: 5, SK: 5, UA: 5,
  KZ: 6, RO: 6, RU: 6, PT: 7,
};
/** Middle, and how far from it the postcodes that start so are: `[latitude, longitude, kilometres]`. */
type Area = [latitude: number, longitude: number, kilometres: number];
const AREAS = areaList.countries as unknown as Record<string, Record<string, Area>>;
/** Countries whose postcodes the source misplaces too often to tell a small town by one. */
const ROUGH_AREAS = new Set(['RU', 'UA']);
/** The narrowest area a postcode is in: "35290" is in 352, Gran Canaria, and not in all of 35. */
const areaOf = (digits: string, country: string) => [4, 3, 2].map((length) => AREAS[country]?.[digits.slice(0, length)]).find(Boolean);
/** How far outside its postcodes' area a town's own middle may be. */
const AREA_MARGIN_KM = 15;
/** Territories with a French postcode, each a country of its own here. */
const FRENCH_TERRITORIES: Record<string, string> = {
  971: 'GP', 972: 'MQ', 973: 'GF', 974: 'RE', 975: 'PM', 976: 'YT', 980: 'MC', 986: 'WF', 987: 'PF', 988: 'NC',
};
/** The country whose postcodes an address there has. */
const postcodesOf = (country: string) => Object.values(FRENCH_TERRITORIES).includes(country) ? 'FR' : country;
/** Entries of one name this near one another are one town, or a town and its parts. */
const ONE_TOWN_KM = 15;
/** A quarter is this near the middle of its town. */
const QUARTER_KM = 5;
/** Countries whose every postal locality the gazetteer has: a name it knows once there is one town's. */
const EVERY_LOCALITY = new Set(['AT', 'BE', 'CH', 'DE', 'FR', 'IT', 'LI', 'LU', 'NL']);
/**
 * Elsewhere a town of fewer thousand people than this can share its name with a village the gazetteer has not, even where
 * its postcode or its province is.
 */
const TOWN_THOUSANDS = 5;
/** How far from its province's capital a town may be. */
const PROVINCE_KM = 50;
/** A town of this many thousand people is meant and not a village the gazetteer has not, nor a hamlet of so many times fewer. */
const CITY_THOUSANDS = 20;
const HAMLET_TIMES = 50;

function distanceKm(from: Pick<EventPlace, 'latitude' | 'longitude'>, latitude: number, longitude: number): number {
  const radians = Math.PI / 180;
  const a = Math.sin((latitude - from.latitude) * radians / 2) ** 2
    + Math.cos(from.latitude * radians) * Math.cos(latitude * radians) * Math.sin((longitude - from.longitude) * radians / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

const inArea = (town: EventPlace, [latitude, longitude, radius]: Area, margin: number) => distanceKm(town, latitude, longitude) <= radius + margin;

/** A town an address can mean, by its name in the gazetteer, and whether no other can be meant. */
interface Reading {
  place: EventPlace;
  name: string;
  certain: boolean;
}

/** The town these entries of a name are, uncertain when they are several or one can have a namesake. It is named as a scan there is. */
function townOf(towns: readonly NamedTown[], written: string, { locatePlace }: Gazetteer, fewest: number): Reading | null {
  const main = towns.reduce<NamedTown | null>((best, town) => (!best || town.thousands > best.thousands ? town : best), null);
  if (!main) return null;
  const others = towns.filter((town) => distanceKm(main, town.latitude, town.longitude) > ONE_TOWN_KM);
  const { thousands, ...place } = main;
  const certain = thousands >= fewest
    && (!others.length || (thousands >= CITY_THOUSANDS && others.every((town) => town.thousands * HAMLET_TIMES <= thousands)));
  const scan = certain ? locatePlace(`${written}, ${main.country}`) : null;
  return { certain, name: main.name, place: scan?.precision === 'city' && distanceKm(scan, main.latitude, main.longitude) <= ONE_TOWN_KM ? scan : place };
}

/** The first of these readings that is certain, or else the first. */
const surest = (readings: readonly (Reading | null)[]) => readings.find((reading) => reading?.certain) ?? readings.find(Boolean) ?? null;

/** The ways an address writes a town: with its district's number, its post's sorting mark or its province. */
function writings(text: string): string[] {
  const town = text.trim().replace(/[\s,;.-]+$/, '');
  const plain = town.replace(/\s*\([^()]*\)$/, '').replace(/\s+(?:[NS]?[VØ]|[CKNS])$/, '').replace(/\s+[IVX]+\.\s?ker(?:\.|ület)?$/i, '').replace(/\s+CEDEX(?:\s+\d{1,2})?$/i, '').replace(/[\s-]+\d{1,2}(?:\s?(?:er?|e|[eè]me))?(?:\s+arrondissement)?$/i, '').trim();
  return [...new Set([town, plain, plain.split(/\s+-\s+/)[0]!])].filter((name) => /\p{L}{2}/u.test(name));
}

/** The town a postcode stands beside, when one of that name is where the postcode is. */
function townByPostcode(digits: string, text: string, country: string, gazetteer: Gazetteer): Reading | null {
  const territory = country === 'FR' ? FRENCH_TERRITORIES[digits.slice(0, 3)] : undefined;
  const area = areaOf(digits, country);
  // A postcode that starts like none of the country's is another country's.
  if (AREAS[country] && !area && !territory) return null;
  const fewest = territory || EVERY_LOCALITY.has(country) ? 0 : area && !ROUGH_AREAS.has(country) ? TOWN_THOUSANDS : CITY_THOUSANDS;
  return surest(writings(text).flatMap((name) => {
    const named = gazetteer.townsNamed(name, territory ?? country);
    if (territory || !area) return townOf(named, name, gazetteer, fewest);
    const within = (among: Area, margin: number) => townOf(named.filter((town) => inArea(town, among, margin)), name, gazetteer, fewest);
    // Of two Montagnacs, one is in the area and the other just outside. Arles, 13200, is far from the other 132s, Marseille's.
    const only = country === 'FR' ? townOf(named, name, gazetteer, fewest) : null;
    return [within(area, 0), within(area, AREA_MARGIN_KM), only?.certain ? within(AREAS[country]![digits.slice(0, 2)]!, AREA_MARGIN_KM) : null];
  }));
}

/** "63300 THIERS", "00-950 Warszawa", "Musterstr. 1, 10115 Berlin", "1000-001 LISBOA", "1012 AB Amsterdam". */
const POSTCODE_THEN_TOWN = /(?:^|[\s,;])(?:[A-Z]{1,2}-)?(\d{4,6}|\d{3} \d{2}|\d{2}-\d{3}|\d{4}-\d{3})[\s,]+(['’]?\p{L}[^\d,;]*(?:\d{1,2}[^\d,;]*)?)/gu;
/** "Laisvės g. 1, Druskininkai, LT-66119". */
const TOWN_THEN_POSTCODE = /(?:^|,)\s*([^,\d]+),\s*(?:[A-Z]{2}-)?(\d{4,6})$/;
const POSTCODE = /(?:^|[\s,;(-])(\d{4,7}|\d{3} \d{2}|\d{2}-\d{3}|\d{4}-\d{3})(?=$|[\s,;)])/g;
/** "Houston, Texas 77002", "NORTHFORK, WV 24868-1234". */
const STATE_THEN_ZIP = /^(?:.*,)?\s*([^,]+,\s*[^,\d]+?),?\s+(\d{5})(?:-\d{4})?$/;
/** What a Spanish address writes between its number and its town: "Bajo", "Local derecha", "Planta 1". */
const PREMISES = String.raw`(?:baj[oa]s?|local|planta|piso|puerta|nave(?= )|esquina|esq|izq|dcha|derecha|izquierda|entresuelo)(?:\s+(?:\d+|\p{L}|baja|derecha|izquierda))?`;
const ONLY_PREMISES = new RegExp(`^${PREMISES}$`, 'iu');
/** Opening or closing its line, and no floor: "Unit B2 2nd Floor" is no postcode. */
const BRITISH_POSTCODE = /^([A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})(?=$|[\s,](?!fl))|(?:^|[\s,])([A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})$/i;
const CANADIAN_TOWN = /^[^,\d]+,\s*(?:AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT)$/;
/** A quarter or a building goes by these names and not a town, or a French department and a town elsewhere. */
const NO_TOWN = /^(?:(?:la |le )?(?:gare|bourg)|centre(?:[- ]ville)?|centro|centrum|zentrum|mitte|bahnhof|stazione|estaci[oó]n|city|downtown|aube|indre|mayenne|vienne)$/i;
/** A street and its number, with a flat's at most: in "Calle Ejemplo 1 Ripollet, Barcelona" a town follows it. */
const STREET = new RegExp(String.raw`\d(?:\s?(?:\p{L}|bis|ter))?(?:\s(?:lok\b.*|${PREMISES}))?$`, 'iu');
/** A province's capital written before the town, "İstanbul, Gebze", is this many times larger. */
const CAPITAL_TIMES = 4;
/** Countries whose addresses need a state, a province or a postcode of letters to tell a town. */
const OWN_LINES = new Set(['US', 'GB', 'CA']);

function lineTown(line: string, country: string, gazetteer: Gazetteer): Reading | null {
  const { locatePlace } = gazetteer;
  const city = (place: EventPlace | null) => place?.precision === 'city' && place.country === country ? { place, name: place.name, certain: true } : null;
  if (country === 'US') {
    const [, town, zip] = STATE_THEN_ZIP.exec(line) ?? [];
    const found = town ? city(locatePlace(town, { countries: ['US'] })) : null;
    const area = zip ? AREAS.US![zip.slice(0, 3)] : undefined;
    return found && area && inArea(found.place, area, AREA_MARGIN_KM) ? found : null;
  }
  if (country === 'GB') {
    const [, first, last] = BRITISH_POSTCODE.exec(line) ?? [];
    return first || last ? city(locatePlace((first ?? last)!, { countries: ['GB'] })) : null;
  }
  if (country === 'CA') return CANADIAN_TOWN.test(line) ? city(locatePlace(line, { countries: ['CA'] })) : null;
  // The two letters of a Dutch postcode are no part of the town.
  const address = country === 'NL' ? line.replace(/(\d{4})\s?[A-Z]{2}(?=[\s,])/, '$1') : line;
  const [, before = '', after = ''] = TOWN_THEN_POSTCODE.exec(address) ?? [];
  return surest([...address.matchAll(POSTCODE_THEN_TOWN), ['', after, before]].map(([, postcode, town]) => {
    const digits = postcode!.replace(/\D/g, '');
    return digits.length === POSTCODE_DIGITS[country] || (country === 'PT' && digits.length === 4) ? townByPostcode(digits, town!, country, gazetteer) : null;
  }));
}

/** The town an address without a postcode ends with: "ul. Przykładowa 1, Gliwice", "Calle Ejemplo 1, Ripollet, Barcelona". */
function lastTown(name: string, address: readonly string[], country: string, gazetteer: Gazetteer): Reading | null {
  const parts = address.flatMap((line) => line.split(',')).map((part) => part.trim()).filter((part) => part && !ONLY_PREMISES.test(part));
  const last = parts.at(-1) ?? '';
  if (!last || /\d/.test(last) || NO_TOWN.test(last)) return null;
  const townNamed = (written: string, fewest: number) => {
    const town = townOf(gazetteer.townsNamed(written, country), written, gazetteer, EVERY_LOCALITY.has(country) ? 1 : fewest);
    // "Santa Cruz" can be another than Santa Cruz de Tenerife.
    return town && { ...town, certain: town.certain && !nameKey(town.name).startsWith(`${nameKey(written)} `) };
  };
  // A province goes by its capital's name, and closes the address after the town ("Ripollet, Barcelona"): the last word is
  // the town itself after a street and its number, or in France, whose departments have names of their own.
  const before = parts.at(-2) ?? name;
  const towns = gazetteer.townsNamed(before, country);
  // Another town may stand earlier, "Getafe, Calle Ejemplo 1, Madrid", or with a number where a village has no streets,
  // "Rovinka 12, Bratislava". "La Défense, Puteaux" is a quarter and its town.
  const earlier = [...parts.slice(0, -2), ...(parts.length > 1 && STREET.test(before) ? [before.replace(/\s+(?:č|nr|no|n)?\.?\s*\d.*$/iu, '')] : [])]
    .map((part) => gazetteer.townsNamed(part, country)).filter((named) => named.length);
  const alone = (town: Reading | null) =>
    town && earlier.every((named) => named.some(({ latitude, longitude }) => distanceKm(town.place, latitude, longitude) <= QUARTER_KM)) ? town : null;
  if (parts.length < 2 ? !towns.length || nameKey(before) === nameKey(last) : STREET.test(before) || (country === 'FR' && !towns.length)) return alone(townNamed(last, CITY_THOUSANDS));
  const town = parts.length < 2 || /\d/.test(before) ? null : townNamed(before, TOWN_THOUSANDS);
  const largest = Math.max(...towns.map(({ thousands }) => thousands));
  return town && gazetteer.townsNamed(last, country).some((capital) =>
    distanceKm(town.place, capital.latitude, capital.longitude) <= PROVINCE_KM && capital.thousands * CAPITAL_TIMES >= largest) ? alone(town) : null;
}

/** Whether an address holds a postcode of one of these countries' lengths. "Broučkova 1234" has too few digits for one. */
function hasPostcode(address: readonly string[], countries: readonly string[]): boolean {
  const lengths = countries.map((country) => POSTCODE_DIGITS[postcodesOf(country)]);
  return address.some((line) => [...line.matchAll(POSTCODE)].some(([, code]) => lengths.some((length) => !length || code!.replace(/\D/g, '').length === length)));
}

/** Countries whose addresses close with two letters for a state or a province: "Vitória, ES", "Como, CO", "Bern, BE". */
const LETTERED_REGIONS = new Set(['AR', 'AU', 'BR', 'CA', 'CH', 'IN', 'IT', 'MX', 'MY', 'RO', 'US']);

/** The country an address closes with, "…, Lons, France, FR", and the address without it. */
function statedCountry(lines: readonly string[], hinted: readonly string[]): { stated: string | null; address: string[] } {
  const address = [...lines];
  let stated: string | null = null;
  for (let last = address.at(-1); last; last = address.at(-1)) {
    const word = last.split(',').at(-1)!.trim();
    const country = /^(?:[A-Z]{2}|\p{L}[\p{L} .'-]{3,})$/u.test(word) ? countryCode(word) : null;
    const region = word.length === 2 ? hinted.some((hint) => LETTERED_REGIONS.has(hint)) : country === 'GE' && hinted.includes('US');
    if (!country || (region && country !== hinted[0])) break;
    stated ??= country;
    address.pop();
    const rest = last.slice(0, last.length - word.length).replace(/[\s,]+$/, '');
    if (rest) address.push(rest);
  }
  return { stated, address };
}

export interface PointHints {
  /** Countries the point is likely in, strongest first. */
  countries?: readonly string[];
}

/** `pointPlace` of index.ts, over the gazetteer it is given. */
export function placeOfPoint(point: string | null | undefined, hints: PointHints, gazetteer: Gazetteer): EventPlace | null {
  const [name = '', ...lines] = (point ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  // A Chinese address runs from the province down, without a town's name to end it.
  if (!lines.length || lines.some((line) => /\p{Script=Han}/u.test(line))) return null;
  const hinted = [...new Set((hints.countries ?? []).map((country) => country.toUpperCase()))];
  const { stated, address } = statedCountry(lines, hinted);
  const countries = stated ? [stated] : hinted;
  if (!countries.length) return null;
  let readings = countries.map((country) => surest([...address].reverse().map((line) => lineTown(line, postcodesOf(country), gazetteer)))).filter((reading) => reading !== null);
  // A postcode that led to no town leaves a doubt about every other word.
  if (!readings.length && !OWN_LINES.has(countries[0]!) && !hasPostcode(address, countries)) {
    const [likeliest = null, ...rest] = countries.filter((country) => !OWN_LINES.has(country)).map((country) => lastTown(name, address, country, gazetteer));
    readings = likeliest ? [likeliest, ...rest.filter((reading) => reading !== null)] : [];
  }
  // Two countries can have a town of that name where the postcode is: 67120 is in Molsheim and in Mölsheim.
  const [first, ...others] = readings;
  return first && readings.every(({ certain }) => certain) && others.every(({ place }) => place.country === first.place.country) ? first.place : null;
}
