
import { readFileSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { DateTime } from 'luxon';
import { CARRIER_DEFINITIONS } from '../core/catalog/definitions.js';
import type { CarrierResult } from '../core/result/index.js';
import { countryCode, timeZoneCountry, usStateTimeZone } from '../core/time/index.js';
import { ambiguousAddressCodes, militaryPostOffice, stateFormName, trackingPlace } from './trackingLocation.js';
import facilityList from './facilities.json' with { type: 'json' };
import hubList from './hubs.json' with { type: 'json' };
import imileBrazil from './imile-brazil.json' with { type: 'json' };
import subdivisionData from './subdivisions.json' with { type: 'json' };
import { CHINESE_CITY_CODES } from './chineseCityCodes.js';
import { nameKey, nameKeys } from './names.mjs';
import { COUNTRY_CODES } from './alpha3.js';
import { placeOfPoint, type NamedTown, type PointHints } from './pointPlace.js';
import { REGION_CLOCK_COUNTRIES, mainZone, otherRegionZones, pointZone, regionZone, splitRegionZone } from './zones.js';

export { carrierHomeZone, dateLocalClocks, type ZoneBasis } from './clocks.js';
export type { PointHints } from './pointPlace.js';

/** Where a scan happened, as precisely as its free-text location allows. */
export interface EventPlace {
  latitude: number;
  longitude: number;
  precision: 'city' | 'country';
  /** ISO 3166-1 alpha-2. */
  country: string;
  name: string;
  /** The facility name, when distinct from the town. */
  site?: string;
  /** The state or province of a place that is its country's, by the code carriers print ("WA"), when the scan names one. */
  region?: string;
}

/** Where a carrier itself puts a scan's facility (`point` on a stored scan). */
export interface EventPoint {
  latitude: number;
  longitude: number;
}

export interface PlaceHints {
  /** Countries the parcel is likely in, strongest first: neighbouring scans, destination, carrier. */
  countries?: readonly string[];
  /** The parcel's carriers, by catalog id: a hub of their own is known by the name they give it. */
  carriers?: readonly string[];
}

interface Airport { code: string; country: string; latitude: number; longitude: number; name: string; town: string }
interface Region { country: string; admin1: string }

interface Gazetteer {
  names: string[];
  /** Country, admin1 and admin2 as indices into `codes`: most of 230,000 places share a few thousand codes. */
  codes: string[];
  country: Uint16Array;
  admin1: Uint16Array;
  admin2: Uint16Array;
  latitude: Float32Array;
  longitude: Float32Array;
  /** In thousands. Postal localities without a census count are 0. */
  population: Uint32Array;
  /** Place indices; alternate names (exonyms, translations) are stored as ~index. */
  keys: Map<string, number | number[]>;
  postcodes: Map<string, { latitude: number; longitude: number }>;
  countries: Map<string, { name: string; latitude: number; longitude: number }>;
  /** First-level regions by name: "ontario" is CA 08. */
  regions: Map<string, Region[]>;
  /** The names of each region, by country and code: "BG.42" is "sofia capital". */
  regionNames: Map<string, string[]>;
  /** Airports with scheduled flights, by IATA code. */
  airports: Map<string, Airport>;
  /** The places of each country, filled when first asked for. */
  byCountry: Map<string, number[]>;
  /** Airports by the words of their names that are neither generic nor their town's ("o hare"), filled when first asked for. */
  airportNames: Map<string, Airport[]>;
}

const DATA = new URL('./places.tsv.br', import.meta.url);
const PINCODES = new URL('./pincodes.json', import.meta.url);
const ZIPCODES = new URL('./zipcodes.json', import.meta.url);
const GB_POSTCODES = new URL('./gb-postcodes.json', import.meta.url);
const AT_POSTCODES = new URL('./at-postcodes.json', import.meta.url);
// Words for facilities and services rather than places ("Agence DPD de La Crau", "PAKETZENTRUM", "ISC NEW YORK NY(USPS)").
const FACILITY_WORDS = new Set(`
  agence agency air airport area branch bureau cedex cidex center centre centro centrum clasificacion colis
  customs delivery depot deposito destination distribution distribuicao dogana douane export facility filiale
  gateway hub import international intl livraison local location logistics logistik mail oddzial office oficina
  operations operativo origin paketzentrum briefzentrum verteilzentrum sortierzentrum zustellbasis zustellstelle
  parcel parcels plateforme platform point postal postfiliale postfach poste pz bz return service services site
  smistamento sort sorter sorting station terminal tratamento tri unidade ufficio warehouse zentrum zoll zollamt
  dhl ups fedex gls dpd tnt usps colissimo chronopost postnl bpost evri hermes cainiao yanwen parcelforce posti
  planzer quickpac amazon express post home house address recipient sender neighbourhood neighborhood unknown
  courrier courier exchange foreign network processing transit worldwide isc ndc idc piac pic pfc ppdc cdis ctc
  gpo nsh rms tmo fpo aeroport aeroporto aeropuerto flughafen luchthaven lufthavn flygplats lentoasema lotnisko
`.trim().split(/\s+/));
// Chinese words for a facility or a part of a town, not a town: "中心扫描" is a centre's scan, not
// Zhongxin in Yunnan, and a "新城" is a town's new district.
const CJK_FACILITY_WORDS = new Set(['中心', '新城']);
// What can come before a town's name at a facility's start: "中国" before a region of China's
// ("中国香港国际机场"), a store's owner and its possessive ("菜鸟的广州…店") and a carrier's name
// ("顺丰鄂州…操作中心").
const CJK_LEAD = /^(?:中国(?=香港|澳门|澳門|台湾|臺灣)|\p{Script=Han}{1,6}?的|顺丰|菜鸟|中通|圆通|申通|韵达|京东|极兔)/u;
// A province of China written without its word for province before a city or county with its own: "山东德州市".
const CJK_PROVINCE = /^(?:黑龙江|内蒙古|安徽|浙江|江西|江苏|吉林|青海|福建|河南|河北|湖南|湖北|新疆|西藏|甘肃|广西|贵州|辽宁|宁夏|山西|山东|陕西|云南|广东|海南|四川)(?=\p{Script=Han}{2,}[市县]$)/u;
// The part of a Japanese town a post office serves, written on to the town's name: east, west, south, north, centre.
const JAPANESE_PART = /^([a-z]{4,}?)(?:higashi|nishi|minami|kita|chuo|honcho)$/;
// Administrative words a town can be written with or without ("Jinhua City", "Guangdong Sheng").
const DIVISION_WORDS = new Set('city province prefecture district subdistrict county shi sheng qu xian si gu do ku ken'.split(' '));
// Words that say a scan happened at an airport ("Frankfurt Airport (FRA)", "HELSINKI-VANTAAN LENTOASEMA").
const AIRPORT_WORDS = new Set('airport aeroport aeroporto aeropuerto flughafen luchthaven lufthavn flygplats lentoasema lotnisko'.split(' '));
// Words of airport names that do not tell one airport from another.
const AIRPORT_NAME_WORDS = new Set(`
  airport international intl regional municipal national field airfield aerodrome air base the de del la le du of and
  city county metropolitan
`.trim().split(/\s+/));
// What a shop that takes parcels opens or closes its name with, whose other words need be no town's: "High Street Post
// Office" is not in Street, nor is "STAZIONE DI SERVIZIO TAMOIL" in Stazione.
const SHOP_NAME: Readonly<Record<string, RegExp>> = {
  GB: /\bpost office\b/i,
  IT: /^\W*(?:bar|caff[eè]|cartoleria|cartolibreria|centro commerciale|copisteria|distributore|edicola|farmacia|ferramenta|lavanderia|libreria|minimarket|negozio|parafarmacia|ricevitoria|stazione di servizio|supermercato|tabacchi|tabaccheria)\b/i,
};
// Region names too vague to place a scan in their country on their own.
const VAGUE_REGIONS = new Set('central capital north south east west centre center islands national federal noord zuid oost'.split(' '));
const LEADING_WORDS = new Set(['de', 'du', 'des', 'di', 'da', 'del', 'della', 'von', 'of']);
// A part of China by a point of the compass, as carriers name their centres there ("South China Transit
// Center"), or the mainland.
const PART_OF_CHINA = /\b(?:(?:(?:north|south)(?:east|west)?|east|west|central|mainland) china|chinese mainland)\b/;
// Articles, which go with a facility word they come before: "EL AEROPUERTO DEL PRAT" is the airport of El Prat.
const ARTICLES = new Set(['el', 'la', 'l', 'le', 'les', 'los', 'las', 'il', 'lo', 'the']);
// Words that join a town's name to the river, region or city it is told apart by: "Weil am Rhein",
// "Bernau bei Berlin", "Boulogne-sur-Mer", "Ústí nad Labem".
const LINKING_WORDS = new Set(['am', 'im', 'der', 'bei', 'upon', 'sur', 'nad', 'pod']);
// The words a letter and its full stop stand for in "Frankfurt a.d. Oder", "Weil a. Rhein", "Bernau b.
// Berlin" or "Ústí n. Labem": "a." is "am" or "an".
const ABBREVIATED_LINKS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  a: [['am'], ['an']], 'a d': [['an', 'der']], b: [['bei']], i: [['im'], ['in']], 'i d': [['in', 'der']],
  n: [['nad']], o: [['ob']], 'o d': [['ob', 'der']], p: [['pod']],
};
// The words a town's full name can put before what brackets after its name hold: "Neustadt (Holstein)"
// is Neustadt in Holstein, "Neustadt (Weinstrasse)" Neustadt an der Weinstraße.
const QUALIFIER_LINKS = ['in', 'an der', 'am', 'an', 'im', 'in der', 'bei', 'ob der', 'nad', 'pod', 'sur', 'upon'];
// Carriers print provinces the way the post does; GeoNames numbers them, but codes the US states as the post does.
const ADMIN_CODES: Record<string, Record<string, string>> = {
  US: Object.fromEntries(`AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND
    OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY`.split(/\s+/).map((code) => [code, code])),
  CA: { AB: '01', BC: '02', MB: '03', NB: '04', NL: '05', NS: '07', ON: '08', PE: '09', QC: '10', SK: '11', YT: '12', NT: '13', NU: '14' },
  AU: { ACT: '01', NSW: '02', NT: '03', QLD: '04', SA: '05', TAS: '06', VIC: '07', WA: '08' },
  BR: {
    AC: '01', AL: '02', AP: '03', AM: '04', BA: '05', CE: '06', DF: '07', ES: '08', MS: '11', MA: '13', MT: '14', MG: '15',
    PA: '16', PB: '17', PR: '18', PI: '20', RJ: '21', RN: '22', RS: '23', RO: '24', RR: '25', SC: '26', SP: '27', SE: '28',
    GO: '29', PE: '30', TO: '31',
  },
  // Mexico's states as US freight carriers print them: "MONTERREY, NL" is in Nuevo León.
  MX: {
    AG: '01', BC: '02', BS: '03', CM: '04', CS: '05', CH: '06', CO: '07', CL: '08', DF: '09', CX: '09', DG: '10',
    GT: '11', GR: '12', HG: '13', JA: '14', EM: '15', MI: '16', MO: '17', NA: '18', NL: '19', OA: '20', PU: '21',
    QT: '22', QR: '23', SL: '24', SI: '25', SO: '26', TB: '27', TM: '28', TL: '29', VE: '30', YU: '31', ZA: '32',
  },
};
/** Names of a region its row in places.tsv leaves out: Mexico City has been one of its country's states by this name since 2016. */
const REGION_NAMES: Partial<Record<string, string[]>> = { 'MX.09': ['ciudad de mexico', 'cdmx'] };
// An Australian state of three letters at the end of a field, after a town or alone, before a postcode at most.
const AUSTRALIAN_STATE = /(?:^|\s)(ACT|NSW|QLD|TAS|VIC|Act|Nsw|Qld|Tas|Vic)(?:\s+\d{4})?$/;
// A place nothing else confirms has to be a known town, not a hamlet with the same name.
const UNCONFIRMED_MIN_THOUSANDS = 15;
// A carrier's own point for a scan has to agree with the town its text names.
const POINT_MAX_KM = 30;
// An airport a scan names has to be this close to the town it names,
const AIRPORT_MAX_KM = 60;
// or this close when the scan names it whole with a word that says it is one: Narita is Tokyo's.
const NAMED_AIRPORT_MAX_KM = 150;
// A hub's name ranks like a town of this many thousand people.
const HUB_THOUSANDS = 50;
// A carrier that delivers in more countries than this is at home in none of them.
const HOME_COUNTRIES_MAX = 6;
// A town only its name places is a namesake when it takes the parcel this far off its way,
const DETOUR_MAX_KM = 6000;
// or, where the scans stop, when it is this far from them and from the parcel's countries.
const LEAP_MAX_KM = 3000;
// There, a city of this many thousand people is known wherever it is written.
const WORLD_CITY_THOUSANDS = 1000;
// A city of this many thousand people is meant by its name among other words, abroad too: "International Helsinki Main".
const LARGE_CITY_THOUSANDS = 500;
/** The city a region is named after ("Santo Domingo Province") has at least this many thousand people. */
const NAMESAKE_THOUSANDS = 100;
// A town this near a longer place name that contains its name may be the one that name means.
const PART_OF_NAME_KM = 50;
// A town further than this from the postcode after it is a namesake.
const POSTCODE_MAX_KM = 100;
// A shop that takes a parcel is this close to the town the parcel came from or went on to.
const SHOP_MAX_KM = 100;
// The most words of a town's name looked up between other words.
const MIDDLE_WORDS = 3;
// Towns of one name in one country whose scores are this close (twice the people at most) are told apart by the scans around them.
const TWIN_SCORE = Math.log10(2);
// A town of that size this many times larger than its namesake in a country the parcel is in keeps its name.
const DOMINANT_TIMES = 10;
// Scans that record paperwork, which an office can file where the parcel is not.
const PAPERWORK_STAGES = new Set(['registered', 'pending', 'customs']);
// Of those, the scans that register the parcel.
const REGISTRATION_STAGES = new Set(['registered', 'pending']);
// The scans of the courier who has the parcel, or of its way back: no notice filed ahead of it.
const COURIER_STAGES = new Set(['out_for_delivery', 'ready_for_pickup', 'delivered', 'exception', 'returned']);
// Such a scan in a town this far off the way between the parcel's handling scans was filed elsewhere.
const AWAY_DETOUR_KM = 300;
// No parcel travels faster than a plane, and two hours absorb a scan clock's rounding and delays.
const PLANE_KMH = 1000;
const CLOCK_SLACK_HOURS = 2;
// Two scans no further apart are in one town, which a parcel may seem to leave and come back to.
const SAME_TOWN_KM = 50;
// A parcel does not fly abroad, back to the town it came from and out again within this time: a lone scan that says so is a notice
// filed ahead. A shorter way is a depot across a border, which a parcel sent astray can see twice.
const FLIGHT_KM = 1000;
const FILED_AHEAD_MS = 72 * 3_600_000;
// For one that names only a far country, not a town there.
const NOTED_AHEAD_MS = 7 * 24 * 3_600_000;
// It takes more scans than this elsewhere to believe a parcel left its destination's country, when the times do not fit.
const RETURN_SCANS = 5;
// A town named once between two scans of another, to which the parcel comes later, was named ahead of it when the way there and
// back takes a lorry longer than the time between the two. A nearer town is seen twice by the rounds of its area, and to one
// farther than `FLIGHT_KM` a parcel sent astray is flown.
const ROUND_TRIP_KMH = 80;
const ROUND_TRIP_MIN_KM = 80;
// A county-level city lies this close to the city of its prefecture.
const COUNTY_MAX_KM = 150;
// A town a carrier names after the city it serves is this close to it.
const SUBURB_MAX_KM = 30;
// One the carrier tells apart by a city in brackets, this close: "Cloppenburg (Oldenburg)".
const BRACKETED_MAX_KM = 100;
// An airport only its bare code names is on the parcel's way when it takes it no further off than this:
// a hub such as Doha between China and Europe.
const AIRPORT_DETOUR_KM = 3000;
// The cargo airports forwarders' lines from China fly to or change planes at, whose letters are the airport's on any
// parcel: with nothing around to weigh the way by, and on a longer way too, as China to Europe through Singapore is.
const CARGO_AIRPORTS = new Set('AMS BRU BUD CDG DFW DOH EZE HKG ICN JFK LAX LGG LHR LUX MAD MIA ORD SIN TPE'.split(' '));
const CARGO_AIRPORT_DETOUR_KM = 7000;

// Swiss Post's former tracker, and relays, end a scan in the site's six-digit number: "Zürich Briefzentrum 801050".
const FACILITIES = new Map(facilityList.map((facility) => [`${facility.country}:${facility.code}`, facility]));
interface Hub {
  country: string;
  names: string[];
  /** Absent for a carrier's site named after the country it serves, which places a scan in that country alone. */
  town?: string;
  /** The clock of a site without a town, where its country keeps several (clocks.ts). */
  zone?: string;
  /** The state, province or canton, where carriers write one after the town. */
  admin1?: string;
  /** The facility's own name, when the carrier's words are not the town's. */
  site?: string;
  airport?: string;
  latitude?: number;
  longitude?: number;
  /** The carriers whose hub this is; any carrier's when absent. */
  carriers?: string[];
  /**
   * Named so only alone, by a country's name: the carriers' whole place, on a parcel nothing puts
   * in that country. The town's own name is still the town.
   */
  alone?: true;
  /** The town its name alone means, though a smaller one in another state has it whole: "Newcastle" is Newcastle upon Tyne. */
  main?: true;
}
// Names carriers give a hub instead of its town ("ROISSY" is Paris-Charles de Gaulle, not
// Roissy-en-Brie), and hubs the gazetteer cannot place by name ("SEKOCIN STARY", "Fenggang Town", "TERRASSON").
const HUBS = new Map<string, Hub[]>();
for (const hub of hubList as Hub[]) for (const name of hub.names) HUBS.set(nameKey(name), [...HUBS.get(nameKey(name)) ?? [], hub]);

let loaded: Gazetteer | null = null;

/** Indian PIN codes by town: runs of PINs `[first, last, town]`, in order, and the towns. */
interface Pincodes { towns: [string, number, number][]; ranges: [number, number, number][] }
let pincodes: Pincodes | null = null;
/** US ZIP Code prefixes by the town most of their codes are in: `[town, state, latitude, longitude]`. */
let zipPrefixes: Record<string, [string, string, number, number]> | null = null;
/** British postcode districts, "SW1A": the town each is in and where the district is, `[town, latitude, longitude]`. */
let postcodeDistricts: Record<string, [string, number, number]> | null = null;

function gazetteer(): Gazetteer {
  if (loaded) return loaded;
  // Parsed straight from bytes: substrings of one decompressed string would keep all 10 MB of it alive.
  const bytes = brotliDecompressSync(readFileSync(DATA));
  const rows: string[][] = [];
  for (let start = 0; start < bytes.length;) {
    let end = bytes.indexOf(10, start);
    if (end < 0) end = bytes.length;
    const fields: string[] = [];
    for (let field = start; field <= end;) {
      let stop = bytes.indexOf(9, field);
      if (stop < 0 || stop > end) stop = end;
      fields.push(bytes.toString('utf8', field, stop));
      field = stop + 1;
    }
    rows.push(fields);
    start = end + 1;
  }
  const count = rows.filter((fields) => fields[0] === 'P').length;
  const data: Gazetteer = {
    names: [], codes: [],
    country: new Uint16Array(count), admin1: new Uint16Array(count), admin2: new Uint16Array(count),
    latitude: new Float32Array(count), longitude: new Float32Array(count), population: new Uint32Array(count),
    keys: new Map(), postcodes: new Map(), countries: new Map(), regions: new Map(), regionNames: new Map(), airports: new Map(), byCountry: new Map(),
    airportNames: new Map(),
  };
  const codeIndex = new Map<string, number>();
  const code = (value: string) => {
    let index = codeIndex.get(value);
    if (index === undefined) {
      index = data.codes.push(value) - 1;
      codeIndex.set(value, index);
    }
    return index;
  };
  const add = (key: string, entry: number) => {
    const existing = data.keys.get(key);
    if (existing === undefined) data.keys.set(key, entry);
    else if (typeof existing === 'number') {
      if (existing !== entry) data.keys.set(key, [existing, entry]);
    } else if (!existing.includes(entry)) existing.push(entry);
  };
  let index = 0;
  for (const fields of rows) {
    if (fields[0] === 'P') {
      const [, name, ascii, country, admin1, admin2, latitude, longitude, population, alternates] = fields;
      data.names.push(name!);
      data.country[index] = code(country!);
      data.admin1[index] = code(admin1!);
      data.admin2[index] = code(admin2!);
      data.latitude[index] = Number(latitude);
      data.longitude[index] = Number(longitude);
      data.population[index] = Number(population);
      for (const key of [...nameKeys(name!), ...(ascii ? nameKeys(ascii) : [])]) add(key, index);
      for (const key of alternates ? alternates.split(',') : []) add(key, ~index);
      index += 1;
    } else if (fields[0] === 'Z') {
      const [, country, postcode, latitude, longitude] = fields;
      data.postcodes.set(`${country}:${postcode}`, { latitude: Number(latitude), longitude: Number(longitude) });
    } else if (fields[0] === 'C') {
      const [, country, name, longitude, latitude] = fields as [string, string, string, ...string[]];
      data.countries.set(country, { name, latitude: Number(latitude), longitude: Number(longitude) });
    } else if (fields[0] === 'R') {
      const [, country, admin1, names] = fields as [string, string, string, string];
      const keys = [...names.split(','), ...REGION_NAMES[`${country}.${admin1}`] ?? []];
      data.regionNames.set(`${country}.${admin1}`, keys);
      for (const key of keys) data.regions.set(key, [...data.regions.get(key) ?? [], { country, admin1 }]);
    } else if (fields[0] === 'A') {
      const [, code, country, latitude, longitude, name, town] = fields as [string, string, string, string, string, string, string];
      data.airports.set(code, { code, country, latitude: Number(latitude), longitude: Number(longitude), name, town });
    }
  }
  loaded = data;
  return data;
}

/** Loads the gazetteer ahead of the first request that needs it. */
export function preloadPlaces(): void {
  gazetteer();
}

function distanceKm(latitude1: number, longitude1: number, latitude2: number, longitude2: number): number {
  const radians = Math.PI / 180;
  const a = Math.sin((latitude2 - latitude1) * radians / 2) ** 2
    + Math.cos(latitude1 * radians) * Math.cos(latitude2 * radians) * Math.sin((longitude2 - longitude1) * radians / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

/** The gazetteer's places in a country. */
function countryPlaces(country: string): readonly number[] {
  const data = gazetteer();
  if (!data.byCountry.size) {
    data.country.forEach((code, index) => {
      const name = data.codes[code]!;
      const list = data.byCountry.get(name);
      if (list) list.push(index);
      else data.byCountry.set(name, [index]);
    });
  }
  return data.byCountry.get(country) ?? [];
}

/** Every town of a country that goes by exactly this name, its spelling aside: "ST ETIENNE" gives each Saint-Étienne of France. */
function townsNamed(name: string, country: string): NamedTown[] {
  const data = gazetteer();
  const key = nameKey(name);
  const found = new Set([key, saintsWritten(key)].flatMap((written) => data.keys.get(written) ?? []).map((entry) => (entry < 0 ? ~entry : entry)));
  return [...found].filter((index) => data.codes[data.country[index]!] === country).map((index) => ({
    latitude: data.latitude[index]!, longitude: data.longitude[index]!, precision: 'city', country, name: data.names[index]!, thousands: data.population[index]!,
  }));
}

/** How far a point is from a country: from the nearest of its towns. */
function countryDistanceKm(country: string, latitude: number, longitude: number): number {
  const data = gazetteer();
  let nearest = Infinity;
  for (const index of countryPlaces(country)) {
    nearest = Math.min(nearest, distanceKm(latitude, longitude, data.latitude[index]!, data.longitude[index]!));
  }
  return nearest;
}

/** The state or province of the town nearest a point in a country, by postal code ("IL", "ON", "NSW"). */
function regionNear(country: string, latitude: number, longitude: number): string | null {
  const data = gazetteer();
  let nearest = -1;
  let best = Infinity;
  for (const index of countryPlaces(country)) {
    const distance = distanceKm(latitude, longitude, data.latitude[index]!, data.longitude[index]!);
    if (distance < best) [nearest, best] = [index, distance];
  }
  if (nearest < 0) return null;
  const admin1 = data.codes[data.admin1[nearest]!] ?? '';
  const postal = Object.entries(ADMIN_CODES[country] ?? {}).find(([, code]) => code === admin1)?.[0];
  return postal ?? admin1;
}

/**
 * The zone of an airport a scan names by its IATA code: alone ("AMS"), as
 * forwarders write their air legs, with an airport word ("JFK Airport") or with
 * the airport's country or state ("BNE, AU"). A bare code places nothing on a
 * map unless the parcel's way bears it out (`placesForEvents`), but it can
 * still tell a scan's clock.
 */
export function airportTimeZone(location: string): string | null {
  const data = gazetteer();
  const text = location.trim();
  const { country, place } = trackingPlace(text);
  const airport = airportCode(data, text) ?? codedAirport(data, country ? place : text, country)?.airport;
  return airport ? placeTimeZone({ ...airport, precision: 'city', name: airport.town }) : null;
}

const ZONED_REGIONS = new Set(['US', 'CA', 'AU', 'BR']);
const zoneCache = new Map<string, string | null>();
const regionCache = new Map<string, string | null>();

/** The state or province of a town in a country whose zones follow them, cached. */
function townRegion(place: EventPlace): string | null {
  if (place.region || place.precision !== 'city') return place.region ?? null;
  const key = `${place.country}|${place.latitude.toFixed(2)}|${place.longitude.toFixed(2)}`;
  if (regionCache.has(key)) return regionCache.get(key)!;
  const region = regionNear(place.country, place.latitude, place.longitude);
  if (regionCache.size >= CACHE_SIZE) regionCache.clear();
  regionCache.set(key, region);
  return region;
}

/**
 * The zone a scan at this place keeps its clock on: its country's, or where a
 * country keeps several, its state's or region's (the US, Canada, Mexico, Brazil,
 * Russia), the part's where a state is split by place (Florida's Panhandle, West Texas),
 * or the zone whose principal place lies nearest. A place that names
 * only a country with several zones takes the one most of its people live on.
 * Null for a country the tz database does not know.
 */
export function placeTimeZone(place: EventPlace): string | null {
  if (place.precision === 'country') return (place.region ? regionZone(place.country, place.region) : null) ?? mainZone(place.country);
  const key = `${place.country}|${place.latitude.toFixed(2)}|${place.longitude.toFixed(2)}`;
  if (zoneCache.has(key)) return zoneCache.get(key)!;
  const region = REGION_CLOCK_COUNTRIES.has(place.country) ? regionNear(place.country, place.latitude, place.longitude) : null;
  const zone = (region ? splitRegionZone(place.country, region, place.latitude, place.longitude) ?? regionZone(place.country, region) : null)
    ?? pointZone(place.country, place.latitude, place.longitude);
  if (zoneCache.size >= CACHE_SIZE) zoneCache.clear();
  zoneCache.set(key, zone);
  return zone;
}

/**
 * The clock of a town in a state or province part of which keeps another, as
 * `placeTimeZone` reads it there (Florida's Panhandle keeps Central time). Null
 * in a region of one clock, or for a town the place reader does not find there.
 */
export function splitRegionTownZone(country: string, region: string, town: string): string | null {
  const others = otherRegionZones(country, region);
  const name = town.trim();
  if (!others.length || !name) return null;
  const place = locatePlace(`${name}, ${region}`, { countries: [country] });
  if (!place || place.precision !== 'city' || place.country !== country || (place.region && place.region !== region)) return null;
  const zone = placeTimeZone(place);
  return zone && (zone === regionZone(country, region) || others.includes(zone)) ? zone : null;
}

/** The instant a time stands for and the offset it states, in minutes; none for UTC, which says no place's clock. */
function statedClock(time: string | null | undefined): { at: number; offset: number } | null {
  const raw = time?.trim() ?? '';
  if (!/[+-]\d\d:?\d\d$/u.test(raw)) return null;
  const parsed = DateTime.fromISO(raw, { setZone: true });
  return parsed.isValid && parsed.offset !== 0 ? { at: parsed.toMillis(), offset: parsed.offset } : null;
}

function zoneOffset(zone: string | null, at: number): number | null {
  return zone ? DateTime.fromMillis(at, { zone }).offset : null;
}

/** The instant an ISO 8601 time stands for, when it gives its offset. */
function instant(time: string | null | undefined): number | null {
  if (!time || !/(?:Z|[+-]\d\d:?\d\d)$/i.test(time.trim())) return null;
  const value = Date.parse(time);
  return Number.isFinite(value) ? value : null;
}

/**
 * The scans the parcel was not at. A scan that records paperwork, or names only
 * a country, can be filed ahead of the parcel: customs clears it at the
 * destination's office while it is still abroad, and a destination carrier
 * registers it before it has left. The scans that handle it in a town say
 * where it is, and such a scan is away when:
 * - it lies more than 300 km off the way between the handling scans before
 *   and after it, measured from a country's nearest town;
 * - the parcel would have flown faster than a plane between it and the
 *   handling scan before or after it;
 * - the handling scans around it are in other countries, and the parcel
 *   only comes to its country later. For a scan that registers the parcel, those that
 *   name only a country tell it too: a label made in New Jersey between two in China. One in the
 *   destination's country needs no later scan there: the parcel is still on its way;
 * - it registers the parcel in a country it names alone, after the parcel
 *   was handled elsewhere and before it was handled there;
 * - it registers a parcel of a carrier based in China (`chinese`) in the country it
 *   ends in, before the scans of the way there, which name no place;
 * - it registers the parcel in its destination's country, no scan has handled it there yet, and it comes from
 *   abroad: it was handled or registered in another country, or a carrier based in China registered it
 *   without a place.
 * A scan that handles the parcel can be a notice filed elsewhere too
 * ("Customs clearance status updated" in Mexico City between two scans in
 * Leipzig): see `detours`.
 */
function awayScans(
  places: readonly (EventPlace | null)[],
  stages: readonly (string | null | undefined)[],
  times: readonly (string | null | undefined)[],
  destination: string | null | undefined,
  chinese: boolean,
): Set<number> {
  const away = new Set<number>();
  const paperwork = (index: number) => PAPERWORK_STAGES.has(stages[index] ?? '');
  const handling = places.flatMap((place, index) => place && !paperwork(index) ? [index] : []);
  for (const index of detours(places, handling, stages, times, destination)) away.add(index);
  for (const index of notedAhead(places, handling.filter((index) => !away.has(index)), times, destination)) away.add(index);
  const met = handling.filter((index) => !away.has(index));
  const handled = met.filter((index) => places[index]!.precision === 'city');
  const end = destination ?? places.filter((place, index) => place && !paperwork(index)).at(-1)?.country;
  const reach = (from: EventPlace, to: EventPlace) => from.precision === 'country'
    ? countryDistanceKm(from.country, to.latitude, to.longitude)
    : distanceKm(from.latitude, from.longitude, to.latitude, to.longitude);
  places.forEach((place, index) => {
    if (!place || away.has(index) || (place.precision === 'city' && !paperwork(index))) return;
    const before = handled.filter((at) => at < index).at(-1);
    const after = handled.find((at) => at > index);
    const offWay = () => {
      if (before === undefined || after === undefined) return false;
      const [from, to] = [places[before]!, places[after]!];
      return reach(place, from) + reach(place, to) - distanceKm(from.latitude, from.longitude, to.latitude, to.longitude) > AWAY_DETOUR_KM;
    };
    const at = instant(times[index]);
    const flown = (other: number | undefined) => {
      const then = other === undefined || at === null ? null : instant(times[other]);
      return then !== null && reach(place, places[other!]!) > PLANE_KMH * (Math.abs(at! - then) / 3_600_000 + CLOCK_SLACK_HOURS);
    };
    const elsewhere = (other: number | undefined) => other === undefined || places[other]!.country !== place.country;
    const registers = REGISTRATION_STAGES.has(stages[index] ?? '');
    // Before any handling scan, the first country is where the parcel started, unless it is the one it ends in.
    // Scans read without their times (`dateLocalClocks`) keep the office of a label there: its clock dates that record.
    const ahead = (scans: readonly number[]) => {
      const [last, next] = [scans.filter((at) => at < index).at(-1), scans.find((at) => at > index)];
      return next !== undefined && elsewhere(last) && elsewhere(next) && (last !== undefined || place.country === end)
        && ((registers && at !== null && place.country === destination) || places.some((later, at) => at > next && later?.country === place.country && !paperwork(at)));
    };
    // A clearance between two handling scans of one other country far from there, less than a week apart, or after the parcel
    // reached its destination, in a country it had left: filed elsewhere, ahead of the parcel or behind it.
    const cleared = () => {
      if (registers || !paperwork(index)) return false;
      const [last, next] = [met.filter((at) => at < index).at(-1), met.find((at) => at > index)];
      if (last === undefined || !elsewhere(last) || !elsewhere(next) || reach(place, places[last]!) <= FLIGHT_KM) return false;
      if (next === undefined) return places[last]!.country === destination && met.some((at) => at < last && places[at]!.country === place.country);
      const [left, back] = [instant(times[last]), instant(times[next])];
      return stateGroup(places[last]!.country) === stateGroup(places[next]!.country) && stateGroup(places[last]!.country) !== stateGroup(place.country)
        && left !== null && back !== null && back - left <= NOTED_AHEAD_MS;
    };
    const unreached = () => place.precision === 'country' && registers && before !== undefined
      && !handled.some((at) => at < index && places[at]!.country === place.country);
    // Yanwen's parcels to the US, which YWE's hub in Texas records before Yanwen has them, and whose way there names no place.
    // They too keep the office where they are read without their times.
    const beforeSetting = () => {
      const next = stages.findIndex((stage, at) => at > index && Boolean(stage) && !paperwork(at));
      return registers && at !== null && chinese && place.country === end && !CHINA.has(place.country) && met.every((at) => at > index)
        && next >= 0 && !places[next];
    };
    if (offWay() || flown(before) || flown(after) || ahead(handled) || (registers && ahead(met)) || cleared() || unreached() || beforeSetting()) away.add(index);
  });
  if (!destination) return away;
  const registers = (index: number) => REGISTRATION_STAGES.has(stages[index] ?? '');
  // The first carrier's copy of the delivering one's registration, at its second and place, announces the parcel too.
  const copies = (index: number) => stages[index] === 'in_transit' && places.some((place, at) => place && registers(at)
    && instant(times[at]) === instant(times[index]) && place.latitude === places[index]?.latitude && place.longitude === places[index].longitude);
  const announces = (index: number) => places[index]?.country === destination && instant(times[index]) !== null && (registers(index) || copies(index));
  const abroad = met.filter((index) => !announces(index));
  // A follower's own row ("Tracking added", pending) tells nothing of where the parcel comes from.
  const fromAbroad = abroad.length > 0 || places.some((place, index) => stages[index] === 'registered'
    && (place ? place.country !== destination : chinese && !CHINA.has(destination)));
  if (!fromAbroad || abroad.some((index) => places[index]!.country === destination)) return away;
  places.forEach((_, index) => { if (announces(index)) away.add(index); });
  return away;
}

/**
 * The lone scans that name only a country the parcel ends in or comes to later, between two of another country far
 * from it, less than a week apart: Canada's customs approves the data of a parcel that is still in China. No parcel
 * flies there, back and out again in that time. A scan in the country the parcel started in stays.
 */
function notedAhead(places: readonly (EventPlace | null)[], handled: readonly number[], times: readonly (string | null | undefined)[],
  destination: string | null | undefined): number[] {
  const at = (index: number) => stateGroup(places[index]!.country);
  return handled.filter((scan, index) => {
    const [before, after] = [handled[index - 1], handled[index + 1]];
    if (places[scan]!.precision !== 'country' || before === undefined || after === undefined || at(before) !== at(after) || at(scan) === at(before)
      || at(scan) === at(handled[0]!)) return false;
    const [left, back] = [instant(times[before]), instant(times[after])];
    if (left === null || back === null || back - left > NOTED_AHEAD_MS) return false;
    const { country } = places[scan]!;
    return (country === destination || handled.some((later, other) => other > index + 1 && places[later]!.country === country))
      && countryDistanceKm(country, places[before]!.latitude, places[before]!.longitude) > FLIGHT_KM;
  });
}

/**
 * The scans the parcel could not have reached and left in time: of the scans that handle it,
 * the longest run a plane could have carried it through says where it was, and one outside it more
 * than 300 km off the way between the two around it, or, before the first, in a country the run only
 * comes to later, was filed elsewhere. One on the way stays: its clock is wrong, not its place.
 * Before that, one between two scans of a town that no plane could have reached and come back from
 * in the time between them was filed elsewhere too, and so was a lone one far abroad between two scans
 * of a town within three days, when the parcel comes to that country later: DHL's "Customs clearance status
 * updated" in Paris and SkyPostal's customs entry in São Paulo, before the flight there. So was one at the depot that will
 * deliver, between two scans of the one the parcel is at, sooner than a lorry goes there and back: a delivery assigned
 * to Montreal before the parcel is sorted in Toronto.
 */
function detours(places: readonly (EventPlace | null)[], handled: readonly number[], stages: readonly (string | null | undefined)[],
  times: readonly (string | null | undefined)[], destination: string | null | undefined): number[] {
  const at = handled.map((index) => instant(times[index]));
  // From a country named alone, from its nearest town. How far two countries are apart says nothing.
  const known = new Map<string, number>();
  const apart = (one: number, other: number) => {
    const [from, to] = [places[handled[one]!]!, places[handled[other]!]!];
    if (from.precision === 'city' && to.precision === 'city') return distanceKm(from.latitude, from.longitude, to.latitude, to.longitude);
    if (from.country === to.country || from.precision === to.precision) return 0;
    const [area, town] = from.precision === 'country' ? [from, to] : [to, from];
    const key = `${area.country}|${town.latitude}|${town.longitude}`;
    if (!known.has(key)) known.set(key, countryDistanceKm(area.country, town.latitude, town.longitude));
    return known.get(key)!;
  };
  const flies = (one: number, other: number) => at[one] === null || at[other] === null
    || apart(one, other) <= PLANE_KMH * (Math.abs(at[other]! - at[one]!) / 3_600_000 + CLOCK_SLACK_HOURS);
  // Each leg can fit by the two hours a clock may be off while the way there and back does not: one scan has one clock.
  const back = new Set<number>();
  // Two countries named alone, which `apart` can't tell apart, are one town only when they are the same.
  const sameTown = (one: number, other: number) => {
    const [from, to] = [places[handled[one]!]!, places[handled[other]!]!];
    return apart(one, other) <= SAME_TOWN_KM && (from.country === to.country || from.precision === 'city' || to.precision === 'city');
  };
  const country = (index: number) => stateGroup(places[handled[index]!]!.country);
  handled.forEach((_, index) => {
    if (index === 0 || index === handled.length - 1 || back.has(index - 1) || at[index - 1] === null || at[index + 1] === null) return;
    const [here, around] = [country(index), country(index - 1)];
    if (around === here || country(index + 1) !== around) return;
    const time = at[index + 1]! - at[index - 1]!;
    const way = Math.min(apart(index - 1, index), apart(index, index + 1));
    if (way <= FLIGHT_KM || time > (way > LEAP_MAX_KM ? NOTED_AHEAD_MS : FILED_AHEAD_MS)) return;
    const stage = stages[handled[index]!] ?? '';
    // Back in the country it left, the parcel had moved on in the other one, or been there for days; else it goes there later,
    // or ends there.
    let arrived = index - 1;
    while (arrived > 0 && country(arrived - 1) === around) arrived -= 1;
    const moved = [...handled.keys()].slice(arrived, index - 1).some((other) => apart(other, index - 1) > SAME_TOWN_KM
      || (at[other] !== null && at[index] !== null && at[index]! - at[other]! > FILED_AHEAD_MS));
    const late = here === country(0) && moved && !COURIER_STAGES.has(stage);
    const early = here !== country(0) && (handled.some((_, other) => other > index + 1 && country(other) === here)
      || (Boolean(destination) && here === stateGroup(destination!) && !COURIER_STAGES.has(stage)));
    if (late || early) back.add(index);
  });
  handled.forEach((scan, index) => {
    if (back.has(index) || places[scan]!.country === places[handled[0]!]!.country) return;
    const far = (other: number) => !back.has(other) && apart(index, other) > AWAY_DETOUR_KM;
    const around = [...handled.keys()].filter(far);
    const [before, after] = [around.filter((other) => other < index).at(-1), around.find((other) => other > index)];
    if (before === undefined || after === undefined || at[before] === null || at[after] === null || !sameTown(before, after)) return;
    const time = at[after]! - at[before]!;
    if (apart(before, index) + apart(index, after) > PLANE_KMH * (time / 3_600_000 + CLOCK_SLACK_HOURS)) back.add(index);
  });
  handled.forEach((scan, index) => {
    if (index === 0 || index === handled.length - 1 || back.has(index) || back.has(index - 1) || at[index - 1] === null || at[index + 1] === null) return;
    // What the courier does there, the parcel is there for. Scans of one time, a day's midnight, say nothing about the way.
    if (COURIER_STAGES.has(stages[scan] ?? '') || at[index - 1] === at[index + 1]) return;
    const [before, here, after] = [handled[index - 1]!, handled[index]!, handled[index + 1]!].map((scan) => places[scan]!.precision);
    if (before !== 'city' || here !== 'city' || after !== 'city' || !sameTown(index - 1, index + 1)) return;
    const [there, home] = [apart(index - 1, index), apart(index, index + 1)];
    if (Math.min(there, home) > ROUND_TRIP_MIN_KM && Math.max(there, home) <= FLIGHT_KM && there + home > ROUND_TRIP_KMH * ((at[index + 1]! - at[index - 1]!) / 3_600_000)
      && handled.some((scan, other) => other > index + 1 && places[scan]!.precision === 'city' && apart(index, other) <= SAME_TOWN_KM)) back.add(index);
  });
  if (back.size) return detours(places, handled.filter((_, index) => !back.has(index)), stages, times, destination).concat([...back].map((index) => handled[index]!));
  if (handled.every((_, index) => index === 0 || flies(index - 1, index))) return [];
  // The longest run ending at each scan. Of two as long, the one that crosses a border: a parcel's one scan
  // at its origin counts for more than a notice from where it goes. A parcel seldom starts in its destination's
  // country, or leaves it again: several notices there before the flight are not a journey there and back.
  const runs: { length: number; before: number }[] = [];
  handled.forEach((_, index) => {
    const home = (at: number) => places[handled[at]!]!.country === destination;
    let best = { length: home(index) && handled.some((_, other) => other > index && !home(other)) ? 1 - RETURN_SCANS : 1, before: -1 };
    for (let before = 0; before < index; before += 1) {
      if (!flies(before, index)) continue;
      const length = runs[before]!.length + (places[handled[before]!]!.country === places[handled[index]!]!.country ? 1
        : home(before) ? 1 - RETURN_SCANS : 1.5);
      if (length >= best.length) best = { length, before };
    }
    runs.push(best);
  });
  const run = new Set<number>();
  for (let index = runs.reduce((best, { length }, other) => length >= runs[best]!.length ? other : best, 0); index >= 0; index = runs[index]!.before) run.add(index);
  const kept = [...run].sort((left, right) => left - right);
  return handled.flatMap((scan, index) => {
    if (run.has(index)) return [];
    const before = kept.filter((other) => other < index).at(-1);
    const after = kept.find((other) => other > index);
    if (after === undefined) return [];
    const { country } = places[scan]!;
    // A kept scan that names this one's country alone was in it, perhaps in this very town.
    const inCountry = (other: number | undefined) => other !== undefined && places[handled[other]!]!.precision === 'country' && places[handled[other]!]!.country === country;
    if (inCountry(before) || inCountry(after)) return [];
    if (before !== undefined) return apart(before, index) + apart(index, after) - apart(before, after) > AWAY_DETOUR_KM ? [scan] : [];
    return places[handled[after]!]!.country !== country && kept.some((other) => other > after && places[handled[other]!]!.country === country) ? [scan] : [];
  });
}

/** `link`: an abbreviated linking word, or the first word it stands for. */
interface Token { key: string; start: number; end: number; link?: true }
/**
 * Where in its field a phrase was read, whether it is all the field says, and whether other
 * words of the name surround it (`middle`, "Example Reading Station Lockers").
 */
interface Phrase { key: string; text: string; rank: number; start: number; end: number; whole: boolean; middle?: boolean }

// The word for a district Thai joins to the district's name, and the one for a province's own town: "อำเภอเมืองสมุทรสาคร".
const THAI_DISTRICT = /^(?:อำเภอ|เขต)(?=\p{Script=Thai}{2})/u;
const THAI_CAPITAL = /^เมือง(?=\p{Script=Thai}{2})/u;

/** A Thai district by its town's name, where only that is known: "อำเภอบางเสาธง" is Bang Sao Thong. */
function thaiTown(word: string): string {
  if (!THAI_DISTRICT.test(word)) return word;
  const { keys } = gazetteer();
  const district = word.replace(THAI_DISTRICT, '');
  return [word, district, district.replace(THAI_CAPITAL, '')].find((name) => keys.has(nameKey(name))) ?? word;
}

function tokens(text: string): Token[] {
  // Chinese, Japanese and Korean script is read by `cjkPhrases`. Latin letters next to it are
  // still a word: "Changsha市". A mark belongs to its letter's word: Thai writes vowels as marks.
  return [...text.matchAll(/(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{M}\p{N}])+/gu)].flatMap((match) => {
    // "BARCELONA2": a depot number glued to the town.
    const word = thaiTown(/\p{L}/u.test(match[0]) ? match[0].replace(/\d+$/u, '') : match[0]);
    // "TrondheimSorter": a facility word joined to its town.
    const [, town, facility] = /^(.*\p{Ll})(\p{Lu}\p{Ll}+)$/u.exec(word) ?? [];
    if (town && FACILITY_WORDS.has(nameKey(facility!))) {
      const end = match.index + town.length;
      return [{ key: nameKey(town), start: match.index, end }, { key: nameKey(facility!), start: end, end: end + facility!.length }];
    }
    const key = nameKey(word);
    return key ? [{ key, start: match.index, end: match.index + word.length }] : [];
  });
}

/**
 * The field's words as printed, then with each abbreviated linking word written out: "Weil a. Rhein"
 * is also "Weil am Rhein" and "Weil an Rhein". A letter after another is an initialism's: CTT's
 * "C.O. RIO DE MOURO" is its operations centre in Rio de Mouro.
 */
function spelledOut(field: string, list: Token[]): Token[][] {
  const dotted = (token: Token | undefined) => token?.key.length === 1 && field[token.end] === '.';
  const printed: Token[] = [];
  let variants: Token[][] = [[]];
  for (let index = 0; index < list.length; index += 1) {
    const token = list[index]!;
    const next = list[index + 1];
    const paired = index > 0 && dotted(token) && dotted(next) && !field.slice(token.end + 1, next!.start).trim()
      ? ABBREVIATED_LINKS[`${token.key} ${next!.key}`] : undefined;
    const words = paired ?? (index > 0 && dotted(token) && !dotted(list[index - 1]) ? ABBREVIATED_LINKS[token.key] : undefined);
    if (!words) {
      printed.push(token);
      variants = variants.map((variant) => [...variant, token]);
      continue;
    }
    const end = paired ? next!.end : token.end;
    printed.push({ ...token, link: true }, ...(paired ? [next!] : []));
    variants = variants.flatMap((variant) => words.map((spelling) => [...variant,
      ...spelling.map((key, at) => ({ key, start: token.start, end, ...(at === 0 ? { link: true as const } : {}) }))]));
    if (paired) index += 1;
  }
  return printed.some((token) => token.link) ? [printed, ...variants] : [list];
}

// French carriers shorten Saint and Sainte: "ST QUENTIN FALLAVIER" is Saint-Quentin-Fallavier. American
// ones shorten Fort and Mount: "Ft. Smith, AR" is Fort Smith.
const SAINTS: Readonly<Record<string, string>> = { st: 'saint', ste: 'sainte', ft: 'fort', mt: 'mount' };

// What ends an Indian company's name.
const COMPANY_FORMS: ReadonlySet<string> = new Set(['corp', 'corporation', 'limited', 'llp', 'ltd']);
// A letter alone, as in a quarter named with initials: "A B Nagar".
const INITIAL = /^\p{L}$/u;
// Titles that begin a saint's name in a town's: San Fernando, Santa Cruz, São Paulo, Sankt Gallen.
const SAINT_TITLES = new Set(['san', 'santa', 'santo', 'sao', 'sant', 'saint', 'sainte', 'sankt']);

/** A word that says more of a name than a facility's or a division's word, a digit or a letter alone. */
function namesMore(token: Token): boolean {
  return token.key.length > 1 && /\p{L}/u.test(token.key) && !FACILITY_WORDS.has(token.key) && !DIVISION_WORDS.has(token.key);
}

/** A key with Saint and Sainte written out: "st albans" is "saint albans". */
function saintsWritten(key: string): string {
  return key.split(' ').map((word) => (Object.hasOwn(SAINTS, word) ? SAINTS[word]! : word)).join(' ');
}

/** The words as printed, then with Saint and Sainte written out where they are shortened. */
function withSaints(list: Token[]): Token[][] {
  const written = list.map((token) => Object.hasOwn(SAINTS, token.key) ? { ...token, key: SAINTS[token.key]! } : token);
  return written.some((token, index) => token !== list[index]) ? [list, written] : [list];
}

/** Phrases worth looking up, most specific first: "zurich mulligen", then "zurich". */
/** The key of the town text with brackets names as a whole, or ''. */
function qualifiedKey(data: Gazetteer, text: string): string {
  const parts = /^([^()]+)\(([^()]+)\)$/u.exec(text.trim());
  const keys = [nameKey(text), ...parts ? QUALIFIER_LINKS.map((link) => `${nameKey(parts[1]!)} ${link} ${nameKey(parts[2]!)}`) : []];
  return keys.find((key) => key && data.keys.has(key)) ?? '';
}

function phrases(field: string): Phrase[] {
  const found: Phrase[] = [];
  const add = (list: Token[], rank: number, whole = false, middle = false) => {
    if (!list.length) return;
    const key = list.map((token) => token.key).join(' ');
    const seen = found.find((phrase) => phrase.key === key);
    // "Guangdong" is all "Guangdong Province" says, once its administrative word is gone.
    if (seen) {
      seen.whole ||= whole;
      if (!middle) delete seen.middle;
    } else if (key.length >= 3) {
      const [start, end] = [list[0]!.start, list.at(-1)!.end];
      found.push({ key, text: field.slice(start, end), rank, start, end, whole, ...(middle ? { middle } : {}) });
    }
  };
  const spans = (list: Token[], offset: number) => {
    for (let count = list.length; count > 0; count -= 1) add(list.slice(0, count), offset + list.length - count + 1, count === list.length);
    // What follows a linking word tells the town apart and is not the town: "Chazelles-sur-Lyon" is
    // not in Lyon, nor "Bernau bei Berlin" in Berlin.
    const linked = list.findIndex((token, index) => index > 0 && (token.link || LINKING_WORDS.has(token.key)));
    const end = linked > 0 ? linked + 1 : list.length;
    for (let start = 1; start < end; start += 1) add(list.slice(start), offset + list.length + start);
    // "Example Reading Station Lockers": a town between other words.
    for (let start = 1; start < Math.min(end, list.length - 1); start += 1) {
      for (let end = start + 1; end < list.length && end - start <= MIDDLE_WORDS; end += 1) {
        add(list.slice(start, end), offset + 2 * list.length + start + list.length - end, false, true);
      }
    }
  };
  for (const all of spelledOut(field, tokens(field).filter((token) => !/^\d+$/.test(token.key))).flatMap(withSaints)) {
    // Facility words alone ("Hub", "Terminal") are no town, whatever GeoNames says.
    if (all.some((token) => !FACILITY_WORDS.has(token.key))) add(all, 0, true);
    let words = all.filter((token, index) => !FACILITY_WORDS.has(token.key)
      && !(ARTICLES.has(token.key) && FACILITY_WORDS.has(all[index + 1]?.key ?? '')));
    const lead = words.findIndex((token) => !LEADING_WORDS.has(token.key));
    // "DES MOINES IA": the word is the town's own, where the gazetteer has a town so named.
    if (lead > 0 && words.some((_, index) => index >= lead && gazetteer().keys.has(words.slice(lead - 1, index + 1).map((token) => token.key).join(' ')))) {
      spans(words.slice(lead - 1), 0);
    }
    const contracted = lead > 0 && words[lead - 1]!.key === 'del' ? words[lead - 1] : undefined;
    words = lead < 0 ? [] : words.slice(lead);
    spans(words, 0);
    // "C.O. LOURES-MARL": the town after a facility's initials.
    const initials = words.findIndex((token) => token.key.length > 1 || field[token.end] !== '.');
    if (initials > 1) spans(words.slice(initials), 1);
    // Spanish and Catalan write "de el" as "del": "AEROPUERTO DEL PRAT" is El Prat's.
    if (contracted) spans([{ ...contracted, key: 'el' }, ...words], 0);
    // "Zhejiang Province Jinhua City": the town without its administrative words.
    const bare = words.filter((token) => !DIVISION_WORDS.has(token.key));
    if (bare.length < words.length) spans(bare, 1);
  }
  return [...found, ...cjkPhrases(field)];
}

/** The county or county-level city written on to its city's or prefecture's bare name: "晋江市" in "泉州晋江市". */
function countyAfterCity(segment: string): string | null {
  if (!/^\p{Script=Han}{5,}(?<=[市县])$/u.test(segment)) return null;
  const data = gazetteer();
  const chinese = (key: string) => candidates(data, key, []).filter((place) => place.country === 'CN' && !place.hub);
  for (let cut = 2; cut <= Math.min(segment.length - 3, 4); cut += 1) {
    const counties = chinese(segment.slice(cut));
    const outer = counties.length ? [...chinese(segment.slice(0, cut)), ...chinese(`${segment.slice(0, cut)}市`)] : [];
    if (counties.some((county) => outer.some((place) => place.admin1 === county.admin1
      && distanceKm(place.latitude, place.longitude, county.latitude, county.longitude) <= COUNTY_MAX_KM))) return segment.slice(cut);
  }
  return null;
}

/**
 * Chinese and Japanese addresses run their divisions together, each closed by its
 * suffix: "广东省深圳市宝安区" is Guangdong province, Shenzhen city, Bao'an district.
 * A facility follows its town without one: "深圳转运中心".
 */
function cjkPhrases(field: string): Phrase[] {
  const found: Phrase[] = [];
  const runs = [...field.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu)]
    .flatMap((run) => {
      const lead = CJK_LEAD.exec(run[0])?.[0];
      return lead && run[0].length - lead.length >= 2
        ? [{ text: run[0], index: run.index }, { text: run[0].slice(lead.length), index: run.index + lead.length }]
        : [{ text: run[0], index: run.index }];
    });
  for (const run of runs) {
    let start = run.index;
    const segments = run.text.split(/(?<=[省市区县府県]|.都)/u);
    const outer = CJK_PROVINCE.exec(segments[0]!)?.[0];
    if (outer) segments.splice(0, 1, outer, segments[0]!.slice(outer.length));
    segments.forEach((whole, index) => {
      const end = start + whole.length;
      const segment = countyAfterCity(whole) ?? whole;
      const add = (key: string, rank: number) => {
        if (key.length >= 2 && !CJK_FACILITY_WORDS.has(key) && !found.some((phrase) => phrase.key === key)) {
          found.push({ key, text: segment, rank, start, end, whole: false });
        }
      };
      // A Chinese city the gazetteer names with its word for city alone ("新乡市") goes by its bare
      // name before a facility's ("新乡转运中心").
      const named = (key: string, rank: number) => {
        add(key, rank);
        if (/^\p{Script=Han}+$/u.test(key)) add(`${key}市`, rank);
      };
      const bare = segment.replace(/[省市区县都府県]$/u, '');
      add(segment, index * 2);
      named(bare, index * 2);
      for (let length = Math.min(bare.length - 1, 4); length >= 2; length -= 1) named(bare.slice(0, length), index * 2 + 3);
      start = end;
    });
  }
  return found;
}

interface Candidate {
  country: string;
  admin1: string;
  admin2: string;
  latitude: number;
  longitude: number;
  /** In thousands. */
  thousands: number;
  alternate: boolean;
  name: string;
  site?: string;
  hub?: boolean;
  /** A hub of one of the parcel's carriers. */
  own?: boolean;
  /** The town its name means in its country when the text writes no state. */
  main?: boolean;
  /** Its own people, in thousands, which count once the text writes its state: by its name alone it is no surer than another hub. */
  people?: number;
  /** The name is the town's whatever the carrier wrote: its words are the facility's. */
  named?: boolean;
}

/**
 * The places a phrase can name. A hub's name replaces the towns of its country that share
 * it, in its state where the hub gives one; a hub of the parcel's carrier stands beside them, ahead ("Buchs" is DPD's depot in
 * Buchs ZH on a DPD parcel, and still the town of St. Gallen or Aargau that says so).
 */
function candidates(data: Gazetteer, key: string, carriers: readonly string[]): Candidate[] {
  const hub = HUBS.get(key)?.find((entry) => !entry.alone && (!entry.carriers || entry.carriers.some((carrier) => carriers.includes(carrier))));
  // At its airport, or at its own point when its village is too small for the gazetteer.
  const airport = hub?.airport ? data.airports.get(hub.airport) : undefined;
  const point = airport ?? (hub?.latitude !== undefined && hub.longitude !== undefined ? { latitude: hub.latitude, longitude: hub.longitude } : undefined);
  let people = 0;
  const towns = [data.keys.get(key) ?? []].flat().flatMap((entry): Candidate[] => {
    const index = entry < 0 ? ~entry : entry;
    const country = data.codes[data.country[index]!]!;
    const admin1 = data.codes[data.admin1[index]!] ?? '';
    if (point && country === hub!.country && !hub!.carriers && (!hub!.admin1 || hub!.admin1 === admin1)) {
      people = Math.max(people, data.population[index]!);
      return [];
    }
    return [{
      country, admin1, admin2: data.codes[data.admin2[index]!] ?? '',
      latitude: data.latitude[index]!, longitude: data.longitude[index]!, thousands: data.population[index]!,
      alternate: entry < 0, name: data.names[index]!,
    }];
  });
  if (!hub || !point) return towns;
  return [...towns, {
    country: hub.country, admin1: hub.admin1 ?? '', admin2: '', latitude: point.latitude, longitude: point.longitude,
    thousands: HUB_THOUSANDS, alternate: false, name: hub.town ?? '', hub: true,
    ...(airport ? { site: airport.name } : hub.site ? { site: hub.site } : {}),
    // The town a carrier's own site or an airport is in, not the site's words: "Sortownia Lisi Ogon" is in Lisi Ogon.
    ...(hub.site || (hub.town && (hub.carriers || key.split(' ').some((word) => AIRPORT_WORDS.has(word)))) ? { named: true } : {}),
    ...(hub.carriers ? { own: true } : {}),
    ...(hub.main ? { main: true, people: Math.max(HUB_THOUSANDS, people) } : {}),
  }];
}

/**
 * A place, and whether the scan's own text says where it is rather than the town's name
 * alone. For a town: how many thousand people it has, and whether other towns share its name.
 */
interface Located {
  place: EventPlace; text: boolean; thousands?: number; shared?: boolean;
  /** Towns of the same name in the same country, far apart, that the text tells apart from `place` no better. */
  twins?: readonly EventPlace[];
  /** Nothing confirms the town, and the text has other words of a name beside it: "Forest Road Post Office" and Forest in Belgium. */
  partOf?: boolean;
  /** The town is a word of a shop's or a post office's name, "BAR VITERBO", which holds only near the scans around it. */
  shop?: boolean;
  /** The text writes the town's own state, province or postcode after it: "HOUSTON, TX 77002". */
  region?: boolean;
  /** The text calls the town by another of its names, an old or a translated one, with other words beside it, and nothing confirms it. */
  renamed?: boolean;
}

/**
 * Turns one carrier location ("ZUERICH, CH", "Härkingen 4622", "Agence DPD de
 * La Crau (283)", "Germany") into a place, or null when the text names no
 * place we can be confident about. A wrong dot is worse than no dot.
 */
export function locatePlace(location: string | null | undefined, hints: PlaceHints = {}): EventPlace | null {
  const found = locateGlossed(location, hints);
  // Alone, a name two towns of a country share alike says neither.
  return found && !found.twins ? found.place : null;
}

/** Where a collection point is, by its name and address on lines of their own, or null when its town is not certain. */
export function pointPlace(point: string | null | undefined, hints: PointHints = {}): EventPlace | null {
  return placeOfPoint(point, hints, { townsNamed, locatePlace });
}

// A Chinese site's name with its English after it in brackets, as Cainiao writes its sites abroad:
// "比利时示例航空站点（BE Liege Example Team）". The English can open with its country's code.
const GLOSSED = /^[^()（）]*\p{Script=Han}[^()（）]*[(（]([^()（）]*\p{Script=Latin}[^()（）]*)[)）]$/u;
// Words only Japanese writes in a depot's name: 営業所 in Japan's own character (Chinese writes 营业所 or 營業所), or any word in kana.
const JAPANESE_SITE = /営業所|[ぁ-ゖァ-ヺー]{2,}/u;
const CODE_OPENED = /^([A-Z]{2})\s+(?=\p{Lu}\p{Ll})/u;

/**
 * `locate`, or, where it finds nothing in a Chinese name, the English the name gives in brackets.
 * A code opening the English is its town's country.
 */
function locateGlossed(location: string | null | undefined, hints: PlaceHints): Located | null {
  const read = locate(location, hints);
  // A depot's name in Japanese is in Japan, unless it names a world city abroad.
  const found = read && read.place.country !== 'JP' && JAPANESE_SITE.test(location ?? '') && (read.thousands ?? 0) < WORLD_CITY_THOUSANDS ? null : read;
  const gloss = found ? undefined : GLOSSED.exec(location?.trim() ?? '')?.[1]?.trim();
  if (!gloss) return found;
  const code = CODE_OPENED.exec(gloss)?.[1];
  if (code && gazetteer().countries.has(code)) {
    const town = locate(gloss.slice(code.length), { ...hints, countries: [code, ...(hints.countries ?? []).filter((other) => other !== code)] });
    if (town?.place.precision === 'city' && town.place.country === code) return town;
  }
  return locate(gloss, hints);
}

// Hong Kong or Macao, with which a place in it opens.
const CHINESE_REGION = /^(?:hong\s?kong|maca[uo]|香港|澳门|澳門)(?!\p{Script=Latin})/iu;

/** The place in Hong Kong or Macao that the text names, with no city of China after it: "Hong Kong/Shenzhen" is either. */
function locateInChineseRegion(text: string, hints: PlaceHints): Located | null {
  const region = CHINESE_REGION.exec(text)?.[0];
  if (!region) return null;
  const after = locate(text.slice(region.length).replace(/^[^\p{L}\d]+|^\s*to\b/iu, ''), { countries: ['CN'] });
  if (after?.place.country === 'CN' && after.place.precision === 'city' && (after.thousands ?? 0) >= NAMESAKE_THOUSANDS) return null;
  // The words after it can name a town abroad, which the China written there rules out: "Macao, Taiping" is not in Malaysia.
  const found = locate(text, hints);
  return found && ['HK', 'MO'].includes(found.place.country) ? found : null;
}

// "CEIBA, PR 00735": ZIP codes in 006, 007 and 009 are Puerto Rico's, in 008 the Virgin Islands'.
const ISLAND_ZIP = /^(\p{L}[^,]*?),?\s+(?:(PR)\s+00[679]\d{2}|(VI)\s+008\d{2})(?:-\d{4})?$/u;
const STATE_FIRST = /^([A-Z]{2}),\s*(\p{L}[^,]*)$/u;

const LOST = '\uFFFD';

/**
 * A town's name with the letters a carrier lost on the way, each a replacement
 * character, filled from the one spelling of a town of `country` that fits:
 * "SAINT-\uFFFDTIENNE" is Saint-Étienne's. A letter inside a word takes the
 * case of the letters beside it, one starting a word the town's own. Null when
 * no letter is lost or no single spelling fits.
 */
function restoredTownName(town: string, country: string): string | null {
  if (!town.includes(LOST)) return null;
  const chars = [...town];
  const source = chars.map((char) => char === LOST ? '(\\p{L})' : /[\s-]/u.test(char) ? '[\\s-]'
    : char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('');
  const pattern = new RegExp(`^${source}$`, 'iu');
  const data = gazetteer();
  const fills = new Set<string>();
  for (const index of countryPlaces(country)) {
    const match = pattern.exec(data.names[index]!);
    if (match) fills.add(match.slice(1).join(' '));
  }
  if (new Set([...fills].map((fill) => fill.toLowerCase())).size !== 1) return null;
  const letters = [...fills][0]!.split(' ');
  const letter = (char: string | undefined) => char !== undefined && char !== LOST && /\p{L}/u.test(char);
  return chars.map((char, at) => {
    if (char !== LOST) return char;
    const filled = letters.shift()!;
    if (!letter(chars[at - 1])) return filled;
    const beside = [chars[at - 1], chars[at + 1]].filter(letter);
    return beside.every((other) => other === other!.toUpperCase()) ? filled.toUpperCase() : filled.toLowerCase();
  }).join('');
}

/**
 * The result with the letters its scans' "Town, Country" places lost restored
 * (`restoredTownName`), in the place and wherever the wording names it.
 */
export function restoreLostLetters(result: CarrierResult): CarrierResult {
  if (!result.events?.some((event) => event.location?.includes(LOST))) return result;
  const restored = new Map<string, string>();
  for (const event of result.events) {
    const [, town, country] = /^(.+), ([^,]+)$/.exec(event.location ?? '') ?? [];
    const code = country ? countryCode(country) : null;
    const name = town && code && !restored.has(town) ? restoredTownName(town, code) : null;
    if (name) restored.set(town!, name);
  }
  if (!restored.size) return result;
  const spell = (text: string) => [...restored].reduce((spelled, [lost, name]) => spelled.replaceAll(lost, name), text);
  return {
    ...result,
    ...(result.last_status_text ? { last_status_text: spell(result.last_status_text) } : {}),
    events: result.events.map((event) => ({
      ...event,
      ...(event.location ? { location: spell(event.location) } : {}),
      ...(event.description ? { description: spell(event.description) } : {}),
    })),
  };
}

/**
 * The result with a scan placed at a UPU office of exchange's code alone, "DEFRAA", placed at the office's town as a
 * reader knows it, "Frankfurt am Main, DE" (`officePlace`). A town of six letters and a code whose location no list
 * holds stay as they are.
 */
export function nameExchangeOffices(result: CarrierResult): CarrierResult {
  const names = new Map<string, string>();
  for (const { location } of result.events ?? []) {
    if (!location || !/^[A-Z]{5}[A-Z0-9]$/.test(location) || names.has(location)) continue;
    const data = gazetteer();
    const office = data.keys.has(nameKey(location)) ? null : officePlace(data, location, [], [])?.place;
    if (office) names.set(location, `${office.name}, ${office.country}`);
  }
  return names.size ? { ...result, events: result.events!.map((event) => {
    const name = names.get(event.location ?? '');
    return name ? { ...event, location: name } : event;
  }) } : result;
}

/** Whether a text opens with a region of a country and its administrative word: "Guangdong Province …". */
function namesRegionOf(data: Gazetteer, text: string, country: string): boolean {
  const words = tokens(text);
  const end = words.findIndex((token) => DIVISION_WORDS.has(token.key));
  return end > 0 && (data.regions.get(words.slice(0, end).map((token) => token.key).join(' ')) ?? []).some((region) => region.country === country);
}

// USPS's name for a centre: its town or part of a state, the state's letters and what the centre does ("METRO NY
// DISTRIBUTION CENTER", "GREENSBORO NC PACKAGE SORTING CENTER"). Copies of it write it in title case.
const US_CENTRE = /^(\p{L}[\p{L} .'-]*?)\s+([A-Z]{2})\s+(?:(?:international|network|package)\s+)?(?:distribution|processing|sorting)\s+center(?:\s+annex)?$/iu;

/**
 * USPS's centre in the state it writes: "METRO NY" is no Metro in Indonesia, and "NORTH BAY CA" is California's, not
 * Ontario's. Letters that are a country's too are that country's on a parcel for it and not for the United States.
 */
function usCentre(text: string, hints: PlaceHints): Located | null {
  const [, town = '', code = ''] = US_CENTRE.exec(text) ?? [];
  const state = code.toUpperCase();
  const context = hints.countries ?? [];
  if (!town || !usStateTimeZone(state) || (context.includes(state) && !context.includes('US'))) return null;
  // A centre named after a part of its state is in the town `hubs.json` gives: "SOUTHERN ME" is in Scarborough.
  const seat = HUBS.get(nameKey(`${town} ${state} distribution center`))?.find((hub) => hub.country === 'US')?.town;
  const inside = locate(`${seat ?? town}, ${state}, US`, { ...hints, countries: ['US'] });
  if (inside?.place.country !== 'US') return null;
  // A state alone is taken for one when nothing else reads the letters: Puerto Rico's towns are not in a state.
  const stateOnly = inside.place.region === state
    && (context.includes('US') || text === text.toUpperCase() || !gazetteer().countries.has(state));
  return inside.place.precision === 'city' || stateOnly ? inside : null;
}

// A country with its postcode after it: "EXAMPLE TOWN, Bulgaria, 0000", "EXAMPLE TOWN, NJ, US, 00000-0000".
const COUNTRY_THEN_POSTCODE = /^(.*[^\s,;])\s*[,;]\s*([^\d,;|()[\]]+?)\s*[,;]\s*((?=[^,;]*\d)[A-Z\d][A-Z\d -]{2,9})$/u;

/** The text with its country last, where a postcode follows it: "EXAMPLE TOWN, 0000, Bulgaria". */
function countryLast(text: string): string {
  const [, before, country, postcode] = COUNTRY_THEN_POSTCODE.exec(text) ?? [];
  // A code that is also a state's or a province's is the town's: "EXAMPLE TOWN, CA, 00000". So is Georgia.
  if (!country || ambiguousAddressCodes.has(country) || nameKey(country) === 'georgia') return text;
  const named = trackingPlace(country);
  return named.country && !named.place ? `${before}, ${postcode}, ${country}` : text;
}

/** `split` reads a country the text names apart from its town; without it the whole text is the town's. */
function locate(location: string | null | undefined, hints: PlaceHints, split = true): Located | null {
  // Chinese feeds part a place with a full-width comma ("，China"): read as a comma, not as a town's name (China, Maine).
  const text = countryLast(shortCity(location?.replace(/，/gu, ',').trim() ?? ''));
  // A military post office's base can be anywhere in its region (`militaryPostOffice`).
  // USPS also writes "APO" alone, the code of Apartadó's airport, which only a parcel of Colombia's can mean.
  if (!text || militaryPostOffice(text) || (text === 'APO' && !hints.countries?.includes('CO'))) return null;
  const korean = koreanOffice(text, hints);
  if (korean) return locate(korean, { countries: ['KR'], carriers: hints.carriers ?? [] }, false);
  if (unknownLetters(text, hints)) return null;
  const numbered = cttOffice(text, hints.carriers ?? []);
  if (numbered) return locate(numbered, hints, split);
  const austrian = austrianPostcodePlace(text, hints);
  if (austrian) return { place: austrian, text: true };
  const facility = facilityPlace(text);
  if (facility) return { place: facility, text: true };
  const centre = usCentre(text, hints);
  if (centre) return centre;
  const zip = zipCodePlace(text, hints.countries ?? []);
  if (zip) return { place: zip, text: true };
  const data = gazetteer();
  // USPS's Puerto Rico and Virgin Islands by their ZIP codes: "CEIBA, PR 00735" is not in Paraná, nor La Ceiba in Honduras.
  const [, islandTown, puertoRico, virginIslands] = ISLAND_ZIP.exec(text) ?? [];
  const island = puertoRico ?? virginIslands;
  if (islandTown && island) {
    const town = locate(islandTown, { ...hints, countries: [island] }, false);
    return town?.place.country === island ? { ...town, text: true } : countryPlace(data, island, true);
  }
  // A US state before its town, on a parcel to the United States: JCEX's "MO, Saint Louis" is in Missouri, not Macao.
  const [, stateFirst, townAfter] = split && hints.countries?.includes('US') ? STATE_FIRST.exec(text) ?? [] : [];
  if (stateFirst && data.countries.has(stateFirst) && data.regionNames.has(`US.${stateFirst}`)) {
    const town = locate(`${townAfter}, ${stateFirst}`, hints);
    if (town?.place.country === 'US' && (town.place.precision === 'city' || town.place.region === stateFirst)) return town;
  }
  const read = split ? trackingPlace(text) : { country: null, place: text };
  // A country's name that opens a Royal Mail office's names no country: "Ireland Wood DO" is in Leeds.
  const explicit = read.country && read.country !== 'GB' && ROYAL_MAIL_OFFICE.test(read.place) ? { country: null, place: text } : read;
  // A state's official name no country is read from ("Paris, French Republic") names a state, not the
  // town that shares one of its words ("Republic", Missouri): the place is what comes before it.
  const last = split && !explicit.country ? [...text.matchAll(/[^,;|()]+/g)].filter((match) => match[0].trim()).at(-1) : undefined;
  if (last && stateFormName(last[0])) {
    const before = text.slice(0, last.index).replace(/[\s,;|(]+$/u, '');
    return before ? locate(before, hints) : null;
  }
  let country = explicit.country && data.countries.has(explicit.country) ? explicit.country : null;
  let rest = explicit.country ? explicit.place : text;
  const context = hints.countries ?? [];
  const carriers = hints.carriers ?? [];
  // A part of China, and at most a facility's words: "North China Hub".
  const words = tokens(text).filter((token) => !FACILITY_WORDS.has(token.key)).map((token) => token.key).join(' ');
  if (words && PART_OF_CHINA.exec(words)?.[0] === words) return countryPlace(data, 'CN', true);
  // "Norcross, Georgia" on a parcel to the United States is in the state.
  if (explicit.country === 'GE' && explicit.place && context.includes('US') && !context.includes('GE') && /[,;]\s*georgia$/iu.test(text)) {
    return locate(`${explicit.place}, GA`, hints);
  }
  // A town named after a country, with the United States in full after it: "JAMAICA United States" is in Queens,
  // not on the island. With no such town it is the United States, unless the parcel is in the named country.
  const american = split && country && country !== 'US' && !context.includes(country)
    ? /^(.*[^\s,])[\s,]+(?:United States(?: of America)?|U\.?S\.?A\.?)$/iu.exec(text)?.[1] : undefined;
  if (american) {
    const town = locate(`${american}, US`, hints);
    return town?.place.country === 'US' ? town : countryPlace(data, 'US', true);
  }
  // An airport's code written for the town and again for its region: Juxi Express's "YYZ YYZ CA".
  const [, doubled, doubledCountry] = /^([A-Z]{3}) \1 ([A-Z]{2})$/.exec(text) ?? [];
  if (doubled && data.airports.has(doubled)) return locate(`${doubled}, ${doubledCountry}`, hints);
  // A country's code before a place in it, as SF Express writes its centres: "CN Guangdong Province Yanbu
  // Distribution Center" is in Guangdong, not Yanbu in Saudi Arabia, and "FR Paris 47A" is in Paris.
  const opened = split && !explicit.country ? CODE_OPENED.exec(text)?.[1] : undefined;
  if (opened && data.countries.has(opened)) {
    const inside = locate(`${text.slice(opened.length).trim()}, ${opened}`, hints);
    if (inside?.place.country === opened && (inside.place.precision === 'city' || namesRegionOf(data, text.slice(opened.length), opened))) return inside;
  }
  // Its office, when the parcel's carrier opens the text with its own name, is in a country it serves.
  const served = country ? [] : officeCountries(text, carriers);
  // Royal Mail's delivery offices are its own on any carrier's parcel, as its mail centres are: "Stoke Newington DO".
  const owners = ROYAL_MAIL_OFFICE.test(text) ? [...carriers, 'royal-mail'] : carriers;
  // A carrier's site named after the country it serves ("MR Pays Bas", Mondial Relay's Dutch network), or whose town no
  // public page tells: that country. Royal Mail has a "Shirley DO" in Southampton and one in Solihull.
  const site = countrySite(text, owners);
  if (site) return countryPlace(data, site.country, true);
  // A port's code is never the town its letters spell: Romocean's "MACAS" is Casablanca, not Macas in Ecuador.
  const port = carriers.some((carrier) => PORT_CODE_CARRIERS.has(carrier)) ? portPlace(data, text, carriers) : null;
  if (port) return port;
  const partner = dpdPartner(text, carriers);
  if (partner !== undefined) return partner ? countryPlace(data, partner, true) : null;
  const clock = clockCountry(text, carriers);
  if (clock) return countryPlace(data, clock, true);
  const abroad = dpdFranceAbroad(text, carriers) ?? postiAbroad(data, text, carriers);
  if (abroad) {
    const town = locate(abroad.town, { countries: [abroad.country], carriers }, false);
    return town?.place.country === abroad.country ? town : countryPlace(data, abroad.country, true);
  }
  const imileSite = carriers.includes('imile') && context.includes('BR') ? imileBrazilSite(text) : null;
  if (imileSite) return imileSite;
  const mexican = context.includes('MX') && deliveredByImile(carriers) ? imileMexicoSite(data, text, carriers) : null;
  if (mexican) return mexican;
  const partnerDepot = context.includes('AU') && deliveredByImile(carriers) ? imileAustraliaDepot(data, text, carriers) : null;
  if (partnerDepot) return partnerDepot;
  // iMile Brazil's distribution centre by its state, "RDC-BA1" in Bahia: the state is known, the town is not.
  const stateCode = carriers.includes('imile') && context.includes('BR') ? IMILE_BRAZIL_CENTRE.exec(text)?.[1] : undefined;
  if (stateCode && ADMIN_CODES.BR![stateCode]) {
    const brazil = countryPlace(data, 'BR', true);
    return brazil && { ...brazil, place: { ...brazil.place, region: stateCode } };
  }
  // A carrier's own site by its whole name, whatever its words name elsewhere: Mondial Relay's "Palau - solità i
  // Plegamans" is not in Palau.
  const ownSite = ownSiteOf(text, context, owners);
  if (ownSite) {
    return { text: true, place: { latitude: round(ownSite.latitude!), longitude: round(ownSite.longitude!), precision: 'city',
      country: ownSite.country, name: ownSite.town!, ...(ownSite.site ? { site: ownSite.site } : {}) } };
  }
  // China after a place in Hong Kong or Macao: "Hongkong International Airport - China".
  const inRegion = split && country === 'CN' ? locateInChineseRegion(rest, hints) : null;
  if (inRegion) return inRegion;
  // A country named after its only city, and the words of an airport: "Hong Kong International Airport".
  const cityAirport = split && country ? countryAirport(data, country, rest) : null;
  const atCityAirport = cityAirport && atAirport(cityAirport, carriers);
  if (atCityAirport) return atCityAirport;
  // A carrier's hub it names alone by a country's name, on a parcel nothing puts in that country:
  // USPS's "JAMAICA" is its international service centre at JFK, in Jamaica, New York. A carrier
  // that delivers only in the hub's country names the same hub: it does not go to the other.
  const alone = split && country && !explicit.place && !context.includes(country)
    ? HUBS.get(nameKey(text))?.find((hub) => hub.alone && (hub.carriers?.some((carrier) => carriers.includes(carrier))
      || carriers.some((carrier) => deliversOnlyIn(carrier, hub.country)))) : undefined;
  const hubAirport = alone?.airport ? data.airports.get(alone.airport) : undefined;
  const hubPoint = hubAirport ?? (alone?.latitude !== undefined && alone.longitude !== undefined ? { latitude: alone.latitude, longitude: alone.longitude } : undefined);
  if (alone?.town && hubPoint) {
    return { text: true, place: { latitude: round(hubPoint.latitude), longitude: round(hubPoint.longitude), precision: 'city',
      country: alone.country, name: alone.town, ...(hubAirport ? { site: hubAirport.name } : alone.site ? { site: alone.site } : {}) } };
  }
  const italian = imileItalyStation(text, context, carriers);
  if (italian) return italian;
  const station = stationPlace(data, text, context, carriers);
  if (station) return station;
  // iMile's other Italian stations, whose letters fit several towns ("MON 02"), are in Italy.
  if (carriers.includes('imile') && context.includes('IT') && IMILE_ITALY_STATION.test(text)) return countryPlace(data, 'IT', true);
  const depot = germanDepotPlace(data, text, context) ?? gofoDepotPlace(data, text, context);
  if (depot) return depot;
  // A station code no airport places names no town either: iMile's Italian "CAN 01" is not Çan, in Turkey.
  if (STATION.test(text) || GERMAN_DEPOT.test(text)) return null;
  // "CAN" on a parcel to Canada: a country's three-letter code, where the parcel is, is that country.
  const countryCode = split ? countryCodePlace(data, text, context) : null;
  if (countryCode) return countryCode;
  // "WA" on a parcel in Australia: a state alone is the state, not the country, town or airport its letters also name.
  const state = split ? statePlace(data, text, explicit, context) : null;
  if (state) return state;
  // "JFK Airport", "BNE, AU": the airport a code names, whatever town has its letters ("SAN" in Mali),
  // unless a town of 100,000 people has them where the airport is ("POA, BR" is Poá).
  const airportNamed = split ? codedAirport(data, rest, country) : null;
  const atNamedAirport = airportNamed && (airportNamed.worded || townThousands(data, airportNamed.airport) < NAMESAKE_THOUSANDS)
    ? atAirport(airportNamed.airport, carriers) : null;
  if (atNamedAirport) return atNamedAirport;
  // "LAX HUB", "CVG Warehouse": a line's hub at the airport its code names, as lines from China name their US gateways,
  // on a parcel known to be in that airport's country: Skroutz's Greek "SLM HUB" is not at Salamanca.
  const [, hubCode, sortingCode] = (split && AIRPORT_HUB.exec(rest)) || [];
  const gateway = airportCode(data, hubCode ?? sortingCode ?? '');
  const atHub = gateway && (country ? gateway.country === country : context.includes(gateway.country))
    ? atAirport(gateway, carriers) : null;
  if (atHub) return atHub;
  // "US ORD gateway": GLS's line from the United States leaves from O'Hare, not from Ord, Nebraska.
  const serviceCentre = split ? USPS_SERVICE_CENTRE.exec(text)?.[1] : undefined;
  const [, gatewayCountry, gatewayCode = ''] = serviceCentre ? [text, 'US', serviceCentre] : (split && AIRPORT_GATEWAY.exec(text)) || [];
  const leaving = airportCode(data, gatewayCode);
  const atGateway = leaving && leaving.country === gatewayCountry ? atAirport(leaving, carriers) : null;
  if (atGateway) return atGateway;
  const hinted = [...context];
  const admin: string[] = [];
  const postcodes: string[] = [];
  // How the country is written after the place, when it is: "(TO)", ", CH", " - CANADA".
  const written = country && rest && text.startsWith(rest) ? text.slice(rest.length) : '';
  // As its two-letter code, which a province can share: "PINEROLO (TO)" is in Turin's, not Tonga.
  const coded = country !== null && /[A-Z]/.test(written) && written.split(/[^A-Za-z]+/).filter(Boolean).every((word) => word === country);
  const bracketed = coded && written.includes('(');
  if (coded) admin.push(country!);
  // A code that ends the text without a comma is the country, unless the town
  // before it is in a state or province of that code: "CURITIBA - PR" is Paraná.
  let looseCountry = false;

  // A trailing code without a comma ("ZUERICH CH"), or one that is also a state
  // or canton ("KOELN, DE", "Buchs SG", "Bad Bevensen (DE)"): a hint either way. A depot's
  // number can follow it: "Example Town - IT (depot 0001)".
  const end = /(?:[\s,;]+([A-Z]{2})|\s*\(([A-Z]{2})\))(?:\s*\((?:\p{L}+\s+)?\d+\))?$/u.exec(rest);
  const trailing = end?.[1] ?? end?.[2];
  if (!country && trailing && data.countries.has(trailing)) {
    const before = rest.slice(0, end!.index + end![0].indexOf(trailing));
    rest = before.replace(/[\s,;(-]+$/, '');
    // A state's code on a parcel in its country hints at no other: "ONTARIO, CA" in the US is no province of Canada.
    if (!writtenStateCountry(data, trailing, context)) hinted.unshift(trailing);
    admin.push(trailing);
    if (end![1] && !/,|;/.test(before) && !ambiguousAddressCodes.has(trailing) && !writtenStateCountry(data, trailing, context)) {
      country = trailing;
      looseCountry = true;
      const beforeCode = split && country === 'CN' ? locateInChineseRegion(rest, hints) : null;
      if (beforeCode) return beforeCode;
    }
  }
  // The country a code after the town names, though some country has a state or an airport of these letters: "ROTTERDAM, NL"
  // on a parcel to the United States, which has no such state, and "Amsterdam, NLD". It confirms a town of that name there.
  const threeLetters = !country && !trailing ? COUNTRY_CODES.get(/,\s*([A-Z]{3})$/.exec(rest)?.[1] ?? '') : undefined;
  if (threeLetters) hinted.unshift(threeLetters);
  const codeNames = threeLetters
    ?? (!country && trailing && end?.[1] && context.length && hinted[0] === trailing && !writtenStateCountry(data, trailing, context) ? trailing : undefined);
  for (const match of rest.matchAll(/\b([A-Z]{2,3})\b/g)) admin.push(match[1]!);
  // An Australian state's three letters in title case as a field of their own, as a provider relays Australia
  // Post's places: "Ipswich, Qld" is in Queensland as "Ipswich, QLD" is.
  for (const field of rest.split(/[,;]/)) {
    const state = /^\s*(Act|Nsw|Qld|Tas|Vic)(?:\s+\d{4})?\s*$/.exec(field)?.[1];
    if (state) admin.push(state.toUpperCase());
  }
  for (const match of rest.matchAll(/(?:\b[A-Z]{1,2}-)?\b(\d{4,5})\b/g)) postcodes.push(match[1]!);
  // French departments and Italian provinces in brackets: "Sausheim 68 (68)", "Cologne (BS)".
  for (const match of rest.matchAll(/\((\d{2}|[A-Z]{2})\)|(?:^|\s)(\d{2})(?=\s|$)/g)) admin.push(match[1] ?? match[2]!);
  const australian = country === 'AU' || (!country && hinted.includes('AU'));
  // A state, province or canton written where one belongs, as a field of its own or at the
  // end of one, before a facility's words at most ("Earth City, MO", "Buchs AG", "LAUREL, MD
  // 20707", "EXAMPLE NY DISTRIBUTION CENTER"): the town is in it.
  const stated = text.split(/[,;|()]/).flatMap((field) => {
    const words = field.trim().split(/\s+/);
    while (words.length > 1 && FACILITY_WORDS.has(nameKey(words.at(-1)!))) words.pop();
    return /(?:^|\s)([A-Z]{2})(?:\s+\d{4,5}(?:-\d{4})?)?$/.exec(words.join(' '))?.[1]
      // Where the parcel is in Australia, most of its states have three letters: "EXAMPLE TOWN QLD" is in Queensland.
      ?? (australian ? AUSTRALIAN_STATE.exec(words.join(' '))?.[1]!.toUpperCase() : undefined) ?? [];
  });

  // Postcodes only confirm a name, and only in a country the scan or the parcel
  // names: on its own, "2024" is more likely a year than a village.
  const countries = country ? [country] : hinted;
  let postcode: { latitude: number; longitude: number; country: string } | null = null;
  for (const code of postcodes) {
    for (const candidateCountry of countries) {
      const entry = data.postcodes.get(`${candidateCountry}:${code}`);
      if (entry) {
        postcode = { ...entry, country: candidateCountry };
        break;
      }
    }
    if (postcode) break;
  }

  // The town of a British postcode or an Indian PIN the text ends with says where a town of the text is not: "Example
  // Hill Post Office, PO14 1AA" is not in Hill, by Bristol.
  const postcodePlace = !country || ['GB', 'IM', 'JE', 'GG'].includes(country) ? britishPostcodePlace(rest)
    ?? (!country && hinted.includes('IN') ? pinPlace(data, rest) : null) : country === 'IN' ? pinPlace(data, rest) : null;
  const fields = rest.split(/[,;|()]|\s+-\s+/).map((field) => field.trim()).filter(Boolean);
  // "O Hare Airport": an airport by its own name, with no town to look near.
  const ownAirport = split && fields.length === 1 ? airportByName(data, fields[0]!, country) : null;
  const atOwnAirport = ownAirport ? atAirport(ownAirport, carriers) : null;
  if (atOwnAirport) return atOwnAirport;
  const fieldTokens = fields.map((field) => tokens(field));
  // The country the first of several fields names alone, as "China" in "China, Sorting Center".
  const leadingCountry = fields.length > 1 ? (({ country: named, place }) => place ? null : named)(trackingPlace(fields[0]!)) : null;
  // "Frankfurt (Oder)": a town whose name has brackets of its own, or whose name joins what the brackets
  // tell it apart by: "Neustadt (Holstein)" is Neustadt in Holstein. In a country the text names, it
  // is that town however small, and no part of its name is another: "Essen (Oldenburg)" is not Essen.
  const qualified = rest.includes('(') ? qualifiedKey(data, rest) : '';
  const wholeName: Phrase[] = qualified ? [{ key: qualified, text: rest, rank: 0, start: 0, end: rest.length, whole: true }] : [];
  const fullName = qualified !== '' && candidates(data, qualified, carriers).some((place) => countries.includes(place.country));
  const fieldPhrases = fields.map((field, index) => fullName ? (index === 0 ? wholeName : [])
    : index === 0 ? [...wholeName, ...phrases(field)] : phrases(field));
  // "KARANG ANYAR, JAWA TENGAH" is Karanganyar: a name the carrier parts in two is the one town of the joined name where
  // the text or the parcel is.
  const [parted, partedRest, ...others] = fieldTokens[0] ?? [];
  if (parted && partedRest && others.every((token) => FACILITY_WORDS.has(token.key)) && namesMore(parted) && namesMore(partedRest) && !data.keys.has(`${parted.key} ${partedRest.key}`)) {
    const key = `${parted.key}${partedRest.key}`;
    const joined = candidates(data, key, []);
    if (countries.some((code) => joined.filter((place) => place.country === code).length === 1)) {
      fieldPhrases[0]!.push({ key, text: key, rank: 0, start: parted.start, end: partedRest.end, whole: true });
    }
  }
  // Japan Post names an office after its town and the part of it, in one word: "KAWASAKIHIGASHI, KANAGAWA".
  const [, townOfOffice] = JAPANESE_PART.exec(parted?.key ?? '') ?? [];
  if (townOfOffice && fieldTokens[0]!.length === 1 && !data.keys.has(parted!.key)) {
    const prefecture = data.regions.get(fieldTokens[1]?.map((token) => token.key).join(' ') ?? '')?.find((region) => region.country === 'JP');
    if (prefecture && candidates(data, townOfOffice, []).some((place) => place.country === 'JP' && place.admin1 === prefecture.admin1)) {
      fieldPhrases[0]!.push({ key: townOfOffice, text: fields[0]!.slice(parted!.start, parted!.start + townOfOffice.length), rank: 0,
        start: parted!.start, end: parted!.end, whole: true });
    }
  }
  // Regions named elsewhere in the text ("STERLING - Virginia - USA", "广东省深圳市") tell towns of one name apart.
  const regions = fieldPhrases.flatMap((list, field) => list.flatMap((phrase) =>
    (data.regions.get(phrase.key) ?? []).map((region) => ({ ...region, field, start: phrase.start, end: phrase.end }))));
  // The longest region name wins where two overlap: "Morona-Santiago Province" is not Santiago Province.
  const outer = regions.filter((region) => !regions.some((other) => other.field === region.field
    && other.start < region.end && other.end > region.start && other.end - other.start > region.end - region.start));
  // One written with the word itself, "Guangdong Province", holds the town beside it.
  const provinces = outer.filter((region) => /^\s+province\b/i.test(fields[region.field]!.slice(region.end)));

  // "South China Transit Center" is in China, not in a town named China in Maine or East China in Michigan,
  // unless a state is written after it ("East China, MI").
  const inChina = PART_OF_CHINA.test(nameKey(rest));
  // "ITA" alone is Italy's code more often than Itá: a town of a country's three letters needs confirming.
  const countryCoded = COUNTRY_CODES.has(text);
  let best: { place: Candidate; score: number; text: string; key: string; field: number; start: number; end: number; backed: boolean; region: boolean; shared: boolean; partOf: boolean; renamed: boolean } | null = null;
  const scored: { place: Candidate; score: number; key: string; text: string; field: number; start: number; end: number }[] = [];
  // The words before a shop's name that say what kind it is. With no name after them they are no shop's: "BAR, ME" is in Montenegro.
  const shopWords = country === 'IT' || (!country && hinted.includes('IT')) ? SHOP_NAME.IT!.exec(fields[0] ?? '')?.[0].length ?? 0 : 0;
  const shopKind = fieldTokens[0]?.some((token) => token.start >= shopWords && namesMore(token) && !admin.includes(token.key.toUpperCase())
    && !trackingPlace(fields[0]!.slice(token.start, token.end)).country) ? shopWords : 0;
  // Whether the text names a town at all, even one nothing confirms.
  let namesTown = false;
  // The carrier's words for each town by its own name: "Asuncion del Paraguay" is Asunción, by any of its names.
  const ownWords = new Map<string, string>();
  const townId = (place: Candidate) => `${place.country}|${place.latitude}|${place.longitude}|${place.name}`;
  // Towns a slash joins ("HALLE / LANDSBERG") name a site between neighbours: a town on either side
  // with one on the other in its country, within 30 km, is confirmed by it, however small.
  const paired = new Set<string>();
  fields.forEach((field, index) => {
    const slash = field.indexOf('/');
    if (slash < 0) return;
    const side = (before: boolean) => fieldPhrases[index]!.filter((phrase) => (before ? phrase.end <= slash : phrase.start > slash))
      .flatMap((phrase) => candidates(data, phrase.key, carriers).filter((place) => !place.hub || place.main));
    const right = side(false);
    for (const one of side(true)) {
      for (const other of right) {
        if (one.country !== other.country || townId(one) === townId(other)
          || distanceKm(one.latitude, one.longitude, other.latitude, other.longitude) > SUBURB_MAX_KM) continue;
        if (!one.hub) paired.add(townId(one));
        if (!other.hub) paired.add(townId(other));
      }
    }
  });
  for (const [fieldIndex, list] of fieldPhrases.entries()) {
    for (const phrase of list) {
      // The words that say what kind of shop it is name no town: "STAZIONE DI SERVIZIO TAMOIL" is not in Stazione.
      if (fieldIndex === 0 && phrase.end <= shopKind) continue;
      const own = data.regions.get(phrase.key) ?? [];
      // Words of a region's name are towns of that region at most: the "Delgado"
      // of "Cabo Delgado Province" is in Mozambique or nowhere.
      const around = outer.filter((region) => region.field === fieldIndex && region.start <= phrase.start
        && region.end >= phrase.end && region.end - region.start > phrase.end - phrase.start);
      const local = around.filter((region) => region.country === country || hinted.includes(region.country));
      const within = local.length ? local : around;
      // A field that only names a region is that region when it follows the town
      // ("STERLING - Virginia - USA"), or when the region is in the parcel's countries
      // ("Santa Catarina" on a Brazilian parcel).
      const named = phrase.whole ? own.filter((region) => (!country || region.country === country)
        && (fieldIndex > 0 || region.country === country || hinted.includes(region.country))) : [];
      // A hub's name inside a longer place name is part of that name: "Beauregard-de-Terrasson"
      // is a village, not the agency at Terrasson, and "Roissy-en-Brie" is no airport. Saint
      // written out makes no longer name: "St Albans" is Saint Albans too.
      const longer = list.filter((other) => other.start <= phrase.start && other.end >= phrase.end
        && other.key.length > phrase.key.length && data.keys.has(other.key) && saintsWritten(other.key) !== saintsWritten(phrase.key));
      // So is a town's, when the longer name is a town where the text or the parcel is, or a city
      // and the shorter name no town there: "Cartagena de Indias" is in Colombia, "Santiago de
      // Compostela" in Spain, but "East London MC" on a British parcel is in London.
      const all = candidates(data, phrase.key, carriers);
      const here = (place: Candidate) => place.country === country || hinted.includes(place.country) || admin.includes(place.country);
      const anyHere = all.some((place) => !place.hub && here(place));
      const longerTowns = longer.flatMap((other) => candidates(data, other.key, carriers))
        .filter((place) => !place.hub && (here(place) || (!anyHere && place.thousands >= NAMESAKE_THOUSANDS)));
      // Elsewhere too, for a town nothing but its country confirms that is no city there: "Mill Hill Post
      // Office" is not in Hill.
      const longerAnywhere = longer.flatMap((other) => candidates(data, other.key, carriers)).filter((place) => !place.hub);
      const near = all.filter((place) => (place.hub ? !longer.length : !longerTowns.length
        || longerTowns.some((other) => distanceKm(place.latitude, place.longitude, other.latitude, other.longitude) <= PART_OF_NAME_KM)));
      const far = near.filter((place) => postcodePlace?.country === place.country
        && distanceKm(place.latitude, place.longitude, postcodePlace.latitude, postcodePlace.longitude) > POSTCODE_MAX_KM);
      // Nor is it a town abroad of the name the postcode's country has too.
      const towns = far.length ? near.filter((place) => place.country === postcodePlace?.country && !far.includes(place)) : near;
      namesTown ||= towns.length > 0;
      // A region abroad that holds no town of the name, after fields that name no town of its country, keeps no city
      // of the name out: "BA - BARI" is the Italian city after its province's letters, not Somalia's Bari region.
      const abroad = (place: Candidate) => named.some((region) => region.country === place.country);
      const unbacked = fieldIndex > 0 && named.length > 0 && !country && !named.some((region) => hinted.includes(region.country))
        && !towns.some(abroad)
        && !fieldPhrases.slice(0, fieldIndex).some((before) => before.some((other) => candidates(data, other.key, carriers)
          .some((place) => !place.hub && abroad(place))));
      for (const place of towns) {
        // A town may still be named like the region it lies in: Moscow in "…, Moscow",
        // Sofia in its own "Sofia-Capital" rather than the province of Sofia around it.
        const namesRegion = ` ${(data.regionNames.get(`${place.country}.${place.admin1}`) ?? []).join(' , ')} `.includes(` ${phrase.key} `);
        const inside = (scope: readonly Region[]) => scope.some((region) =>
          region.country === place.country && (region.admin1 === place.admin1 || namesRegion));
        // …or be the city a region is named after, wherever the line between them runs
        // ("Santo Domingo Province"); a village that shares the name is no such city.
        const namesake = (scope: readonly Region[]) => place.thousands >= NAMESAKE_THOUSANDS
          && own.some((region) => region.country === place.country
            && scope.some((other) => other.country === region.country && other.admin1 === region.admin1));
        // A point of the compass in a region's name is no town at all: "Noord-Holland" is not Amsterdam's quarter Noord.
        if (within.length && (VAGUE_REGIONS.has(phrase.key) || (!inside(within) && !namesake(within)))) continue;
        // Nor is a word of a region's name that is all the field says, unless a city: "Baden-Württemberg, Germany" is not in Baden.
        if (!place.hub && place.thousands < NAMESAKE_THOUSANDS && within.some((region) => region.country === place.country
          && region.start === 0 && region.end === fields[fieldIndex]!.length)) continue;
        const adminCodes = [place.admin1, place.admin2].filter(Boolean);
        const adminMatch = admin.some((code) => adminCodes.includes(code) || ADMIN_CODES[place.country]?.[code] === place.admin1)
          || outer.some((region) => region.country === place.country && region.admin1 === place.admin1
            && (region.field !== fieldIndex || region.end <= phrase.start || region.start >= phrase.end));
        // The state written after it keeps the town: "Washington, MO", "Delaware, OH". Not part of a longer name, "Washington
        // Township, NJ", nor where the code is the region's own country and the parcel may be there: "ONTARIO, CA" on one to Canada.
        const withState = fieldIndex === 0 && adminMatch
          && !own.some((region) => region.country === trailing && region.country !== place.country && context.includes(region.country))
          && fieldTokens[0]!.every((token) => (token.start >= phrase.start && token.end <= phrase.end) || FACILITY_WORDS.has(token.key)
            || /^\d+$/.test(token.key) || admin.includes(token.key.toUpperCase()));
        // So does one after a facility's words, where the parcel is, over a region abroad that nothing puts it in: Correios's
        // "Agência dos Correios, RIO GRANDE - RS" is a town in Rio Grande do Sul, not Río Grande in Puerto Rico.
        const stateHere = fieldIndex > 0 && !country && adminMatch && !longer.length && hinted.includes(place.country)
          && !named.some((region) => hinted.includes(region.country));
        if (named.length && !inside(named) && !withState && !stateHere && !(fieldIndex === 0 && namesake(named))
          && !(unbacked && place.thousands >= NAMESAKE_THOUSANDS)) continue;
        // Nor is a town outside the province the text states: SF Express's "CN Guangdong Province Shengli Industrial
        // Park" is not in Shengli, in Shandong.
        const provincial = provinces.filter((region) => region.country === place.country);
        if (provincial.length && !place.hub && !inside(provincial) && !namesake(provincial)) continue;
        // Nor does a region's name name a small town of its country outside it: "Mid Wales MC"
        // is no village called Wales in England.
        const home = own.filter((region) => region.country === place.country);
        if (home.length && !inside(home) && !withState && !namesake(home)) continue;
        // "Earth City, MO" is not Earth in Texas: a state its country has, and the town is not in.
        // Nor, on a parcel that may be in the US, is "Hillah, NC" the town abroad named so.
        const stateOf = (other: string) => stated.some((code) => code !== place.country
          && data.regionNames.has(`${other}.${ADMIN_CODES[other]?.[code] ?? code}`));
        if (!adminMatch && (stateOf(place.country) || hinted.some((other) => other !== place.country && stateOf(other)))) continue;
        if (inChina && place.country !== 'CN' && !adminMatch && /(?:^| )(?:china|mainland)$/u.test(phrase.key)) continue;
        const postcodeMatch = postcode !== null && postcode.country === place.country
          && distanceKm(postcode.latitude, postcode.longitude, place.latitude, place.longitude) < 30;
        // A hub in one state, where other states have towns of its name, is written with its state: "Vernon, CA".
        if (place.hub && place.admin1 && !place.own && !place.main && !adminMatch && towns.length > 1) continue;
        // The town a name alone means is not a namesake of its country: "Salamanca" is no district of Madrid.
        // Its postcode, or the word for a district, says it is: "28006 Salamanca", "Barrio Salamanca".
        if (!place.hub && !adminMatch && !postcodeMatch && !paired.has(townId(place)) && !/\b(?:barrio|distrito|28\d{3})\b/i.test(rest)
          && towns.some((town) => town.main && town.country === place.country)) continue;
        // Nor the one a name alone means when the text writes the state of another abroad: "SALAMANCA, NY".
        if (place.main && !adminMatch && towns.some((town) => town.country !== place.country && admin.some((code) => code === town.admin1
          || ADMIN_CODES[town.country]?.[code] === town.admin1))) continue;
        // Nor is the town a name alone means the one in another state: "Benito Juárez, Zacatecas" is not in Mexico City.
        if (place.main && outer.some((region) => region.field > fieldIndex && region.country === place.country && region.admin1 !== place.admin1)
          && !adminMatch) continue;
        // Nor is a street named after the hub's town, in brackets after another town: "Cipolletti (av Gral Pacheco)".
        if (place.own && fieldIndex > 0 && !phrase.whole && fieldPhrases[0]!.some((other) => other.whole
          && candidates(data, other.key, carriers).some((town) => town.country === place.country))) continue;
        const inCountry = place.country === country;
        if (country && !inCountry && !((looseCountry || coded) && adminMatch)) continue;
        if (served.length && !served.includes(place.country) && !hinted.includes(place.country)) continue;
        const hint = hinted.indexOf(place.country);
        // In the first country the parcel is known for, the town a name alone means stands before one abroad that only a later one
        // speaks for: "Salamanca" on a parcel delivered in Spain, which a Mexican carrier brought.
        if (hint !== 0 && !country && !adminMatch && !postcodeMatch && !paired.has(townId(place)) && hinted.length
          && towns.some((town) => town.main && town.country === hinted[0])) continue;
        // A country's name that opens the text before other words is that country, not a small town
        // named after it where the parcel goes: JS Express's "China, Sorting Center" on a parcel to the
        // United States is no China in Maine. A state written after it keeps the town: "China, ME". Nor is a word of its
        // name a town: "United States, Montana" is not in United, Pennsylvania.
        if (fieldIndex === 0 && !phrase.whole && leadingCountry !== null) continue;
        if (fieldIndex === 0 && fields.length > 1 && phrase.whole && !inCountry && !adminMatch && !postcodeMatch
          && place.thousands < NAMESAKE_THOUSANDS && leadingCountry !== null) continue;
        // Nor is a region of that country a town abroad: "United States, Montana" is not Montana in Bulgaria.
        if (fieldIndex > 0 && phrase.whole && leadingCountry !== null && place.country !== leadingCountry
          && data.regions.get(phrase.key)?.some((region) => region.country === leadingCountry)) continue;
        const pairMatch = paired.has(townId(place));
        // A county's or city's whole name in Chinese is nobody else's: "新郑市", "肃宁县".
        const inChinese = place.country === 'CN' && !place.hub && /^\p{Script=Han}{2,}(?<=[市县旗盟])$/u.test(phrase.key) && phrase.text.startsWith(phrase.key);
        const confirmed = inCountry || hint >= 0 || adminMatch || postcodeMatch || pairMatch || inChinese;
        if (!confirmed && (place.thousands < UNCONFIRMED_MIN_THOUSANDS || (countryCoded && !place.hub))) continue;
        // A town's other names include old ones (Trenton was Mill Hill): nothing confirming it, only a city's are known enough.
        if (!confirmed && place.alternate && place.thousands < NAMESAKE_THOUSANDS) continue;
        // Between other words, a town is a city where the parcel is, or something else confirms
        // it: "Queen Elizabeth Olympic Park" is not in Elizabeth, New Jersey.
        if (phrase.middle && !place.hub && !place.own && !adminMatch && !postcodeMatch
          && !((inCountry || hint >= 0) && place.thousands >= NAMESAKE_THOUSANDS)) continue;
        // A saint's title begins a longer name: "SAN FDO. DE H." is San Fernando de Henares, not San in Mali.
        if (SAINT_TITLES.has(phrase.key) && fieldTokens[fieldIndex]!.some((token) => token.start >= phrase.end && namesMore(token))) continue;
        // "Anna Nagar" is a quarter of a town in India, not the small town of Nagar, nor is "Krishna Nagar" in Krishna or "A B Nagar" a town.
        if (place.country === 'IN' && !place.hub && (place.alternate || place.thousands < NAMESAKE_THOUSANDS) && (phrase.key === 'nagar'
          ? fieldTokens[fieldIndex]!.some((token) => token.end <= phrase.start && (namesMore(token) || INITIAL.test(token.key)))
          : fieldTokens[fieldIndex]!.find((token) => token.start >= phrase.end)?.key === 'nagar')) continue;
        // A shipper's premises in India go by its company, whose name can open with a small town's: "Silvassa Polymers Ltd"
        // says nothing about where the site is.
        if (place.country === 'IN' && !place.hub && place.thousands < NAMESAKE_THOUSANDS && phrase.start === fieldTokens[fieldIndex]![0]!.start
          && fieldTokens[fieldIndex]!.at(-1)!.start >= phrase.end && COMPANY_FORMS.has(fieldTokens[fieldIndex]!.at(-1)!.key)) continue;
        // A name a division's word follows is that division's, not a town GeoNames counts no
        // people in: "Houjie District" is no town of Houjie.
        if (place.thousands === 0 && !place.hub && DIVISION_WORDS.has(fieldTokens[fieldIndex]!.find((token) => token.start >= phrase.end)?.key ?? '')) continue;
        if (longerAnywhere.length && !place.hub && !adminMatch && !postcodeMatch
          && !((inCountry || hint >= 0) && place.thousands >= NAMESAKE_THOUSANDS)
          && longerAnywhere.every((other) => distanceKm(place.latitude, place.longitude, other.latitude, other.longitude) > PART_OF_NAME_KM)) continue;
        if (!place.alternate && !ownWords.has(townId(place))) ownWords.set(townId(place), phrase.text);
        const score = Math.log10(Math.max(adminMatch && place.people ? place.people : place.thousands, .3) * 1000)
          + (place.alternate ? 0 : 1.8)
          + (inCountry ? 4 : hint >= 0 ? 2.5 - Math.min(hint, 3) * .4 : 0)
          + (adminMatch ? 3 : 0) + (postcodeMatch ? 3 : 0) + (pairMatch ? 3 : 0) + (place.own ? 3 : 0)
          + (place.hub && phrase.whole && fields.length === 1 && phrase.key.includes(' ') ? 3 : 0)
          - phrase.rank * .3 - fieldIndex * .5;
        scored.push({ place, score, key: phrase.key, text: phrase.text, field: fieldIndex, start: phrase.start, end: phrase.end });
        if (!best || score > best.score) {
          best = { place, score, text: phrase.text, key: phrase.key, field: fieldIndex, start: phrase.start, end: phrase.end, backed: inCountry || place.country === codeNames || (end?.[1] !== undefined && place.country === trailing && place.thousands >= NAMESAKE_THOUSANDS) || adminMatch || postcodeMatch || pairMatch || Boolean(place.own), region: adminMatch || postcodeMatch, shared: towns.length > 1 && !pairMatch, renamed: !confirmed && place.alternate
              && fieldTokens[fieldIndex]!.some((token) => namesMore(token) && (token.end <= phrase.start || token.start >= phrase.end)),

            partOf: !confirmed && !place.hub && fieldTokens[fieldIndex]!.some((token) => token.key.length > 3 && namesMore(token)
              && (token.end <= phrase.start || token.start >= phrase.end) && trackingPlace(fields[fieldIndex]!.slice(token.start, token.end)).country !== place.country) };
        }
      }
    }
  }

  if (best) {
    const county = countyIn(data, fieldPhrases[best.field] ?? [], best, carriers);
    const found = county ?? { place: best.place, text: (best.place.alternate && ownWords.get(townId(best.place))) || best.text };
    const atFound = found.place.hub ? null : airportFor(data, rest, fields[best.field] ?? rest, found.place, found.text, country);
    // A smaller town in the same region that ends the part of the text a city begins, close to it, is
    // the carrier's site there: "TORINO MONCALIERI" is a depot in Moncalieri. An airport the text names
    // comes first. A hyphen makes the two one name, a quarter of the city: "Zürich-Mülligen" is in
    // Zürich, and so is "ZUERICH MUELLIGEN", as Mülligen the town lies across a regional border.
    const first = fieldTokens[best.field]![0];
    const nearby = (other: (typeof scored)[number], km = SUBURB_MAX_KM) => other.place.country === best.place.country
      && other.place.admin1 === best.place.admin1 && !other.place.hub && other.place.thousands < best.place.thousands
      && distanceKm(best.place.latitude, best.place.longitude, other.place.latitude, other.place.longitude) <= km;
    // So is a smaller town that a city alone in brackets follows, a little farther off: "Kerpen (Köln)"
    // is in Kerpen.
    const whole = (field: number, from: number, to: number) => fieldTokens[field]!
      .every((token) => (token.start >= from && token.end <= to) || !/\p{L}/u.test(token.key));
    const literal = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const bracketed = best.field > 0 && whole(best.field, best.start, best.end)
      && new RegExp(`${literal(fields[best.field - 1]!)}\\s*\\(\\s*${literal(fields[best.field]!)}\\s*\\)`, 'u').test(rest);
    const suburb = county || atFound || found.place.hub ? undefined : best.start === first?.start ? scored
      .filter((other) => other.field === best.field && other.start >= best.end && nearby(other)
        && !fields[best.field]!.slice(best.end, other.start).includes('-')
        && fieldTokens[best.field]!.every((token) => token.end <= other.end || !/\p{L}/u.test(token.key)))
      .sort((a, b) => b.score - a.score)[0] ?? (bracketed ? scored
      .filter((other) => other.field === best.field - 1 && whole(other.field, other.start, other.end) && nearby(other, BRACKETED_MAX_KM))
      .sort((a, b) => b.score - a.score)[0] : undefined) : undefined;
    const { place, text: carrierWords } = suburb ?? found;
    const airport = suburb ? null : atFound;
    // Keep the carrier's spelling unless it is shouting, all in small letters or in another script than
    // the Latin: "La Crau", but "Köln" for "KOELN", "Shenzhen" for "shenzhenshi" and "Moscow" for "Москва".
    const spelled = (town: Candidate, words: string) => !town.named && /\p{Ll}/u.test(words) && /\p{Lu}/u.test(words)
      && !/(?!\p{Script=Latin})\p{L}/u.test(words) ? words : town.name;
    const name = (town: Candidate) => spelled(town, carrierWords);
    const far = (other: Candidate) => distanceKm(place.latitude, place.longitude, other.latitude, other.longitude) > PART_OF_NAME_KM;
    // Two towns a hyphen joins, far apart in one state, name a site in one of them and say neither: USPS's
    // "EXAMPLE-SAMPLE ST DISTRIBUTION CENTER" can be in the second. Like towns of one name, the scans around tell.
    const between = (other: (typeof scored)[number]) => (fields[best.field] ?? '')
      .slice(Math.min(best.end, other.end), Math.max(best.start, other.start));
    const joined = scored.filter((other) => other.field === best.field && other.key !== best.key && between(other) === '-'
      && other.place.country === place.country && other.place.admin1 === place.admin1 && !other.place.hub && far(other.place))
      .sort((left, right) => right.score - left.score).filter((other, index, all) => all.findIndex((first) => first.key === other.key) === index);
    const twins = county || suburb || place.hub ? [] : [...scored.filter((other) => other.key === best.key && other.place.country === place.country
      && !other.place.hub && other.place.alternate === place.alternate && best.score - other.score < TWIN_SCORE && far(other.place)), ...joined];
    return {
      text: best.backed,
      thousands: place.thousands,
      shared: best.shared,
      // The other words can be its airport's name: "Doha Hamad International Airport".
      ...(best.partOf && !airport ? { partOf: true } : {}),
      ...(best.renamed ? { renamed: true } : {}),
      ...(best.region ? { region: true } : {}),
      ...(!best.region && !postcodePlace && !place.hub && SHOP_NAME[place.country]?.test(rest)
        && fieldTokens[best.field]!.some((token) => namesMore(token) && (token.end <= best.start || token.start >= best.end)) ? { shop: true } : {}),
      place: {
        latitude: round(airport?.latitude ?? place.latitude),
        longitude: round(airport?.longitude ?? place.longitude),
        precision: 'city',
        country: place.country,
        name: name(place),
        ...(place.site ? { site: place.site } : airport ? { site: airport.name } : {}),
      },
      ...(twins.length ? { twins: twins.map(({ place: twin, key, text }) => ({
        latitude: round(twin.latitude), longitude: round(twin.longitude), precision: 'city' as const, country: twin.country,
        name: key === best.key ? name(twin) : spelled(twin, text),
      })) } : {}),
    };
  }
  // "SCSEZA": a UPU office of exchange, in the town of the airport its code names.
  const office = split ? officePlace(data, rest, context, carriers, rest !== text) : null;
  if (office) return office;
  // A hub named after a city that shares a country's name: GIG Logistics' "BENIN HUB"
  // is in Benin City. On a parcel in the city's country, and not in the named one, the
  // city it is, when it is a large one.
  const facilityWords = tokens(rest);
  if (country && !context.includes(country) && text.endsWith(rest) && facilityWords.length
    && facilityWords.every((token) => FACILITY_WORDS.has(token.key))) {
    const town = locate(text, hints, false);
    if (town?.place.precision === 'city' && context.includes(town.place.country) && (town.thousands ?? 0) >= NAMESAKE_THOUSANDS) return town;
  }
  // A town named after a country, with its US state written after it: "JAMAICA NEW YORK" and
  // "JAMAICA PLAIN MA" are in the United States, not in Jamaica.
  if (country && country !== 'US' && explicit.place && text.endsWith(rest) && !context.includes(country)
    && (outer.some((region) => region.country === 'US') || stated.some((code) => usStateTimeZone(code) !== null))) {
    const town = locate(text, hints, false);
    if (town?.place.precision === 'city' && town.place.country === 'US') return town;
  }
  // A two-letter code with no town of its country before it, on a parcel nothing else puts
  // there, may be no country at all: Royal Mail ends its mail centres with MC and its
  // delivery offices with DO, India's states are written like countries. A town the text
  // names where the parcel is settles it; so does any town, for a code no comma or bracket
  // sets apart. A code of that kind with no town at all is then no place either. One the
  // text also names in words, the country or a region of it, is that country:
  // "Example Town, HOLLAND, NL" is not in Holland, Michigan.
  const worded = outer.some((region) => region.country === country)
    || fields.some((field) => { const named = trackingPlace(field); return named.country === country && !named.place; });
  // Carriers Royal Mail hands parcels to write its sites its way: "Thames Valley MC" is its
  // centre in Swindon whatever the carrier, and "Mid Wales MC" somewhere in Wales. So is
  // "Chelmsford MC" on a parcel a reply says is bound for Monaco, unless a town there has the name.
  const royalMail = Boolean(rest) && looseCountry && (country === 'MC' || country === 'DO') && !worded;
  const ownTown = royalMail && context.includes(country!) ? locate(rest, { countries: [country!], carriers }) : null;
  const british = royalMail && !(ownTown?.place.precision === 'city' && ownTown.place.country === country)
    ? locate(rest, { countries: ['GB', ...context], carriers: [...carriers, 'royal-mail'] }) : null;
  if (british?.place.precision === 'city' && british.place.country === 'GB' && (country === 'MC' || namesOffice(rest, british))) return british;
  if (rest && (looseCountry || coded) && !context.includes(country!) && !worded) {
    // Past a comma or a bracket, only a town known on its own: no hamlet where the parcel is.
    const town = locate(rest, looseCountry ? hints : { carriers });
    // Nor, on a parcel in Britain or with Royal Mail, a namesake abroad of a Royal Mail office the gazetteer lacks:
    // "Castle Example DO" is not in Castle, in the United States, though the parcel came from there.
    const abroad = royalMail && (context.includes('GB') || carriers.includes('royal-mail'))
      && town !== null && town.place.country !== country && town.place.country !== 'GB';
    // Nor one abroad that only another of its names finds, among other words: FedEx's "SANBU-GUN SHIBAYAMA-MACHI JP" is in Japan, not in China.
    if (town?.place.precision === 'city' && !abroad && !town.renamed && (looseCountry || context.includes(town.place.country))
      && !(royalMail && country === 'DO' && town.place.country === 'GB' && !namesOffice(rest, town))) return town;
    if (royalMail) return regions.some((region) => region.country === 'GB') ? countryPlace(data, 'GB', true) : null;
    if ((looseCountry || bracketed) && context.length) return null;
  }
  // India Post ends an office's name with its PIN code, and abbreviates some names
  // past reading ("KOL AP TMO 700052"): the PIN's town places a scan that names no
  // town, when the scan or the parcel is in India. A town nothing confirmed is no
  // abbreviation, and its six digits may be a Swiss Post site ("Daillens … 131070").
  const pin = !namesTown && (country === 'IN' || (!country && hinted.includes('IN'))) ? pinPlace(data, rest) : null;
  if (pin) return { place: pin, text: true };
  // A place given by its postcode alone, or after words that name no town: "Example Post Office, SW1A 1AA".
  const postcoded = postcodePlace && postcodePlace.country !== 'IN' && (!namesTown || country || context.includes('GB')) ? postcodePlace : null;
  if (postcoded) return { place: postcoded, text: true };
  // A region alone places its country: "Guangdong Province", or "Santa Catarina"
  // on a Brazilian parcel, though Cape Verde has one too.
  // A code nothing backs is a guess: it tells the scans around it nothing.
  const guessed = Boolean(rest) && (looseCountry || bracketed) && !context.includes(country!);
  // "DPD GERMANY DE": a carrier's operation in a country it names, where the parcel is, or names
  // as "-ian" ("Latvian sorting center"). Two letters are no name: "FR0059" is a depot.
  country ??= fields.map((field) => tokens(field).filter((token) => !FACILITY_WORDS.has(token.key))
    .map((token) => field.slice(token.start, token.end)).join(' '))
    .filter((words) => !/^[A-Z]{2}$/.test(words)).map((words) => /^\p{L}+ian$/iu.test(words) ? words.slice(0, -1) : words).map((field) => trackingPlace(field))
    .find((named) => named.country && !named.place && hinted.includes(named.country))?.country ?? null;
  if (!country) {
    const named = fieldPhrases.flatMap((list, field) => list.filter((phrase) => (phrase.whole ? phrase.key.length >= 4 && !VAGUE_REGIONS.has(phrase.key)
      // "福建省": a province of China by its Chinese name.
      : /^\p{Script=Han}+$/u.test(phrase.key) && phrase.text === fields[field])).map((phrase) => {
      const all = new Set((data.regions.get(phrase.key) ?? []).map((region) => region.country));
      const local = new Set([...all].filter((code) => hinted.includes(code)));
      // A region named by points of the compass alone is one where the parcel is: Royal Mail's
      // "South West Parcel Hub" is not in Cameroon.
      if (phrase.key.split(' ').every((word) => VAGUE_REGIONS.has(word) || word === 'far')) return local;
      return all.size > 1 && local.size ? local : all;
    }));
    country = named.find((set) => set.size === 1)?.values().next().value ?? null;
  }
  // With no town, a country the first field names alone: "China, Sorting Center", or a part of China.
  country ??= leadingCountry ?? (inChina && !stated.length ? 'CN' : null);
  // A country's code a state shares, after a town the reader does not know, on a parcel in that
  // country and in none with such a state: "Example Hub, SK" on a parcel in Slovakia.
  if (!country && trailing && context.includes(trailing)
    && !context.some((other) => other !== trailing && ADMIN_CODES[other]?.[trailing])) country = trailing;
  // A town the reader does not know keeps the state or province written after it, and so its clock.
  const region = guessed ? null : statedRegion(data, stated, country, context);
  const inState = region && countryPlace(data, region.country, true);
  if (inState) return { ...inState, place: { ...inState.place, region: region.code } };
  return country ? countryPlace(data, country, !guessed) : null;
}

// Cities that Chinese carriers shorten to their first character and 市 (city) at the start of a site's name: "乌市" is Ürümqi.
const SHORT_CITIES: Readonly<Record<string, string>> = { 乌市: '乌鲁木齐市', 齐市: '齐齐哈尔市' };

/** The text with a shortened city at its start written whole: "乌市沙区…" is in Ürümqi, not in Shashi. "乌市场" is a market. */
function shortCity(text: string): string {
  const city = SHORT_CITIES[text.slice(0, 2)];
  return city && /^(?!场)\p{Script=Han}/u.test(text.slice(2)) ? city + text.slice(2) : text;
}

// Korea Post opens an office's name with its city's letters: "SL." Seoul, "BS." Busan, "IC." Incheon, never a country's code.
const KOREAN_CITIES: Readonly<Record<string, string>> = { SL: 'Seoul', BS: 'Busan', IC: 'Incheon' };

/**
 * The city a Korea Post office's name opens with, on its parcels: "SL.SANGROK W.C" is in Seoul, not Sierra Leone. Without
 * the dot, the letters are the country's where the parcel may be in it: "BS NASSAU" on a parcel to the Bahamas.
 */
function koreanOffice(text: string, { carriers = [], countries = [] }: PlaceHints): string | undefined {
  const [, city, dot] = carriers.includes('korea-post') ? /^([A-Z]{2})(?:(\.)\s*|\s+)\p{L}/u.exec(text) ?? [] : [];
  return city && (dot || !countries.includes(city)) ? KOREAN_CITIES[city] : undefined;
}

// Carriers that write towns, whose two letters alone ("ML") stand for something other than a country.
const TOWN_WRITERS = new Set(['dhl-ecommerce-pl']);

/** Two letters alone on such a carrier's parcel, which name no country the parcel is not known to be in: not Mali. */
function unknownLetters(text: string, { carriers = [], countries = [] }: PlaceHints): boolean {
  return /^[A-Z]{2}$/.test(text) && !countries.includes(text) && carriers.some((carrier) => TOWN_WRITERS.has(carrier));
}

/** Austrian postcodes, "6020": the town each is named after and where its area is, `[town, latitude, longitude]`. */
let austrianPostcodes: Record<string, [string, number, number]> | null = null;

// Other countries whose postcodes are four digits.
const FOUR_DIGIT_POSTCODES: ReadonlySet<string> = new Set([
  'AF', 'AL', 'AM', 'AR', 'AU', 'BD', 'BE', 'BG', 'CH', 'CV', 'CY', 'DK', 'ET', 'GE', 'GL', 'GW', 'HT', 'HU', 'LI', 'LR', 'LU', 'LV',
  'MD', 'MK', 'MZ', 'NE', 'NL', 'NO', 'NZ', 'PA', 'PH', 'PY', 'SI', 'SV', 'TN', 'VE', 'ZA',
]);

/**
 * Austrian Post's scan placed only at a postcode, four digits alone or after "PLZ": "6020" is Innsbruck. Not on a parcel
 * that may be in another country with such postcodes: "8010" is Graz's, and also one of Zürich's.
 */
function austrianPostcodePlace(text: string, { carriers = [], countries = [] }: PlaceHints): EventPlace | null {
  const [, code] = carriers.includes('austrian-post') ? /^(?:PLZ\s+)?(\d{4})$/.exec(text) ?? [] : [];
  if (!code || countries.some((country) => FOUR_DIGIT_POSTCODES.has(country))) return null;
  austrianPostcodes ??= (JSON.parse(readFileSync(AT_POSTCODES, 'utf8')) as { postcodes: Record<string, [string, number, number]> }).postcodes;
  const found = austrianPostcodes[code];
  return found ? { latitude: found[1], longitude: found[2], precision: 'city', country: 'AT', name: found[0] } : null;
}

// The country of a DPD partner's network as BRT writes it, in Italian, "DPD-ROV-GERMANIA (190)", or by its code, "DPD-NL (378)".
const DPD_PARTNERS: Readonly<Record<string, string>> = { GERMANIA: 'DE', SPAGNA: 'ES', PORTOGALLO: 'PT', SVIZZERA: 'CH', AUSTRIA: 'AT', CHR: 'FR' };
const DPD_PARTNER_CODES: Readonly<Record<string, string>> = { BE: 'BE', DE: 'DE', AT: 'AT', FR: 'FR', NL: 'NL' };

/**
 * The country of a foreign partner's network that BRT and DPD name with a depot's number, never a depot in Italy:
 * "DPD-GE-SPAGNA (194)" is Spain, and "CHR-…" Chronopost's France. Null for one that names several
 * ("DPD-ROV-EST EUROPA (294)"); undefined for other texts, a depot of its own ("DPD Hamburg (123)") and an import depot
 * in Italy ("DPD-IMPORT VERONA (192)") among them. A code is one on BRT's parcels only: "DPD DE MEERN (0520)" is a Dutch depot.
 */
function dpdPartner(text: string, carriers: readonly string[]): string | null | undefined {
  const [, network, words] = /^(DPD|CHR)\b[\s-]*(.*?)\s*\(\d+\)$/.exec(text) ?? [];
  if (!network || /\bIMPORT\b/.test(words!) || !carriers.some((carrier) => carrier === 'brt' || carrier.startsWith('dpd'))) return undefined;
  const named = carriers.includes('brt') ? { ...DPD_PARTNERS, ...DPD_PARTNER_CODES } : DPD_PARTNERS;
  const countries = new Set([network, ...words!.split(/[\s/-]+/)].map((word) => named[word]).filter(Boolean));
  return countries.size > 1 || /\bEUROPA\b/.test(words!) ? null : [...countries][0];
}

// The countries DPD France writes before a partner's depot, in French.
const FRENCH_COUNTRIES: Readonly<Record<string, string>> = {
  ALLEMAGNE: 'DE', BELGIQUE: 'BE', POLOGNE: 'PL', ESPAGNE: 'ES', ITALIE: 'IT', 'PAYS-BAS': 'NL', PORTUGAL: 'PT', AUTRICHE: 'AT',
  SUISSE: 'CH', LUXEMBOURG: 'LU', IRLANDE: 'IE', 'ROYAUME-UNI': 'GB', 'REPUBLIQUE TCHEQUE': 'CZ', HONGRIE: 'HU', SLOVAQUIE: 'SK',
};

/** A partner's depot that DPD France names after its country and its town: "ALLEMAGNE / Aschaffenburg (63741)". */
function dpdFranceAbroad(text: string, carriers: readonly string[]): { country: string; town: string } | undefined {
  if (!carriers.includes('dpd-fr')) return undefined;
  const [, name, town] = /^([A-Z][A-Z -]+?) \/ (\S.*?)(?:\s*\(\d+\))?$/.exec(text) ?? [];
  const country = name ? FRENCH_COUNTRIES[name] : undefined;
  return country ? { country, town: town! } : undefined;
}

/** Posti's site in a country it serves, with that country's code between dashes: "-LT-Kaunas", "-EE-SmartPosti Estonia". */
function postiAbroad(data: Gazetteer, text: string, carriers: readonly string[]): { country: string; town: string } | undefined {
  const [, country, town] = carriers.includes('posti') ? /^-([A-Z]{2})-(\S.*)$/.exec(text) ?? [] : [];
  return country && data.countries.has(country) ? { country, town: town! } : undefined;
}

/** The country that byt and shengao write with its clock's offset instead of a place: "CN+08:00", "US-05:00". */
function clockCountry(text: string, carriers: readonly string[]): string | undefined {
  return carriers.some((carrier) => carrier === 'byt' || carrier === 'shengao') ? /^([A-Z]{2})[+-]\d\d:\d\d$/.exec(text)?.[1] : undefined;
}

/** A CTT site after its office number and its kind: "123456 - (PL) C.O. VILLAVERDE" is "C.O. VILLAVERDE". */
function cttOffice(text: string, carriers: readonly string[]): string | undefined {
  if (!carriers.some((carrier) => carrier === 'ctt' || carrier === 'ctt-express')) return undefined;
  return /^\d{5,8} - \([A-Z]+ ?\) (\S.*)$/.exec(text)?.[1];
}

// A Royal Mail delivery office: "Stoke Newington DO".
const ROYAL_MAIL_OFFICE = /^\S.*\sDO$/;
// What a Royal Mail office's name adds after its town's: "Bradford South DO", "Exeter Rurals DO", "Hockley B DO", "Bedford MK40 DO".
const OFFICE_PART = /^(?:(?:north|south|east|west|central|city|rurals|vale|[a-z]|\S*\d\S*)(?: |$))+$/;

/**
 * Whether a town found in a Royal Mail office's name is the office's town: the name whole, or its start before a part of
 * the town, or before any words after a city's name ("Milton Keynes Kiln Farm DO"). One word of a longer name is not:
 * "Wear Valley DO" is not in Valley, nor "The Hyde DO" in Hyde.
 */
function namesOffice(office: string, found: Located): boolean {
  if (found.place.site) return true;
  const town = nameKey(found.place.name);
  const words = nameKey(office).replace(/^gb /, '');
  if (words === town) return true;
  return words.startsWith(`${town} `) && (OFFICE_PART.test(words.slice(town.length + 1)) || (found.thousands ?? 0) >= NAMESAKE_THOUSANDS);
}

/**
 * A state or province alone, by the code carriers print, as the country it is in with its code:
 * "VIC, AU", "SA AUSTRALIA", or "VIC" in the first country the parcel is likely in that has one,
 * whatever else its letters name (Vic in Spain, Tashkent's airport). Letters that are also a
 * country's are that country where the parcel may be: "SA" is Saudi Arabia on a parcel through it.
 */
function statePlace(data: Gazetteer, text: string, explicit: { country: string | null; place: string }, context: readonly string[]): Located | null {
  const spaced = !explicit.country && /^[A-Z]{2,3}\s+\p{L}/u.test(text) ? trackingPlace(text.replace(/\s+/, ', ')) : null;
  const stated = explicit.country && explicit.place ? explicit : spaced?.country ? spaced : null;
  const code = stated ? stated.place : text;
  if (!/^[A-Z]{2,3}$/.test(code) || (!explicit.place && context.includes(code))) return null;
  const country = stated ? stated.country : stateCountry(data, code, context);
  const found = country && ADMIN_CODES[country]?.[code] ? countryPlace(data, country, true) : null;
  return found && { ...found, place: { ...found.place, region: code } };
}

/**
 * The country whose state or province a printed code names, among those the parcel is likely in:
 * the first that has one. A US or Mexican state's code that is also a country's ("CA", "DE", "IN",
 * "SO") names the state only on a parcel nothing puts outside its country.
 */
function stateCountry(data: Gazetteer, code: string, context: readonly string[]): string | undefined {
  const owner = context.find((other) => ADMIN_CODES[other]?.[code]);
  return (owner === 'US' || owner === 'MX') && data.countries.has(code) && context.some((other) => other !== owner) ? undefined : owner;
}

/**
 * The state or province written after a town the reader does not know: of the country the text
 * names ("EXAMPLE TOWN, AZ, US", "EXAMPLE TOWN, BC, CA"), else of one the parcel is in
 * ("EXAMPLE TOWN, AZ" in the US, or in the US, Canada and Mexico). A code that is also a country
 * the parcel may be in is not one; one that is a country it is not in, as Azerbaijan's, is.
 */
function statedRegion(data: Gazetteer, stated: readonly string[], country: string | null, context: readonly string[]): { country: string; code: string } | null {
  const last = stated.at(-1);
  const owner = country ?? (stated.length > 1 && last && data.countries.has(last) ? last : null);
  if (owner) {
    const code = [...stated].reverse().find((other) => other !== owner && ADMIN_CODES[owner]?.[other]);
    if (code) return { country: owner, code };
    const within = last === owner ? writtenStateCountry(data, owner, context) : undefined;
    return within ? { country: within, code: owner } : null;
  }
  const found = last && !context.includes(last) ? context.find((other) => ADMIN_CODES[other]?.[last]) : undefined;
  return found ? { country: found, code: last! } : null;
}

/** The code after a place's town, "EXAMPLE TOWN, CA" or, before a postcode, "EXAMPLE TOWN, CA, 90001": a state's, a province's or a country's. */
const commaCode = (location: string | null | undefined): string | undefined => (
  /,\s*([A-Z]{2})(?:,\s*(?:\d{4,6}(?:-\d{4})?|[A-Z]\d[A-Z] ?\d[A-Z]\d))?$/.exec(location?.trim() ?? '')?.[1]);

// The code a scan's place ends with after its town, with a comma or not: "DUIVEN NL".
const writtenCountry = (location: string | null | undefined): string | undefined => /\p{L}[\p{L}.'’ -]*[ ,]\s*([A-Z]{2})$/u.exec(location?.trim() ?? '')?.[1];

/**
 * Whether a scan's place writes its town's state or province after it: "DENVER, CO" or
 * "EXAMPLE TOWN, OH" in the US, "EXAMPLE TOWN, ON" in Canada, not "TORONTO, CA".
 */
function writesState(location: string | null | undefined, found: Located | null): boolean {
  const code = commaCode(location);
  return Boolean(code && found && found.place.country !== code && ADMIN_CODES[found.place.country]?.[code]
    && (found.place.precision === 'city' || found.place.region === code));
}

/**
 * A town the reader does not know before a code that is both a country the parcel may be in and a
 * state or province of another ("EXAMPLE TOWN, CA" on a parcel in the US or Canada), on a parcel
 * whose scans write their towns' states: the state, unless another scan places a town in that
 * country without its province ("TORONTO, CA"). On a parcel nothing puts in either country, the
 * town in the state the other scans' towns are in: "ONTARIO, CA" beside "OAKLAND, CA".
 */
function writtenState(index: number, locations: readonly (string | null | undefined)[], found: readonly (Located | null)[], base: readonly string[], carriers: readonly string[]): Located | null {
  const code = commaCode(locations[index]);
  const own = found[index];
  if (!code || (own && (own.place.precision !== 'country' || own.place.region || own.place.country !== code))) return null;
  if (!base.includes(code)) {
    if (!own) return null;
    const text = locations[index]!.trim();
    if (found.some((other, at) => other?.place.country === code && locations[at]?.trim() !== text)) return null;
    const owners = new Set(found.flatMap((other, at) => writesState(locations[at], other) ? [other!.place.country] : []));
    const [owner] = owners;
    const town = owners.size === 1 && ADMIN_CODES[owner!]?.[code] ? cachedPlace(text, [owner!], carriers) : null;
    return town?.place.country === owner ? town : null;
  }
  if (found.some((other, at) => at !== index && other?.place.country === code && !writesState(locations[at], other))) return null;
  const owner = base.find((other) => other !== code && ADMIN_CODES[other]?.[code]);
  const inState = owner ? countryPlace(gazetteer(), owner, true) : null;
  return inState && { ...inState, place: { ...inState.place, region: code } };
}

/**
 * A town known in the country a code names, before a code that is also a state of the country
 * whose states the parcel's other scans write ("Vernon, CA" beside "ATLANTA, GA"): the town of
 * that name in that state, or the state where it has none. A town of 100,000 people keeps its
 * country ("TORONTO, CA"), as does a town on a parcel another scan places in that country
 * ("KELOWNA, BC"), and one the state has none of on a parcel whose scans also write countries after
 * their towns: "HÜCKELHOVEN, DE" beside "EAST RUTHERFORD, NJ" and "PARIS, FR" is in Germany.
 */
function stateNamesake(index: number, locations: readonly (string | null | undefined)[], found: readonly (Located | null)[], base: readonly string[], carriers: readonly string[]): Located | null {
  const code = commaCode(locations[index]);
  const own = found[index];
  const text = locations[index]?.trim();
  if (!code || !text || own?.place.precision !== 'city' || own.place.country !== code || (own.thousands ?? 0) >= NAMESAKE_THOUSANDS) return null;
  const others = found.flatMap((other, at) => (other && at !== index && locations[at]?.trim() !== text ? [{ other, at }] : []));
  const owners = new Set(others.filter(({ other, at }) => writesState(locations[at], other)).map(({ other }) => other.place.country));
  const [owner] = owners;
  if (owners.size !== 1 || owner === code || !ADMIN_CODES[owner!]?.[code]) return null;
  if (others.some(({ other }) => other.place.country === code)) return null;
  const named = cachedPlace(`${text}, ${owner}`, base, carriers);
  if (named?.place.precision === 'country' && others.some(({ other, at }) => other.place.country === commaCode(locations[at]))) return null;
  return named && named.place.country === owner && named.place.region === code ? named : null;
}

/**
 * A town read in a state whose code is also that of a country the parcel is in, or of one where nothing puts it in the
 * state's country either, on a parcel whose other scans write that country after their towns and none in the state's:
 * 4PX's "RICHMOND,CA" beside "VANCOUVER,CA" is in British Columbia. A
 * scan written so says the state's country only by a city the other has none of: OCK's "RICHMOND CA" and "KENNEDY CA"
 * beside "TORONTO CA" are Canada's, but not beside "LOS ANGELES CA".
 */
function countryNamesake(index: number, locations: readonly (string | null | undefined)[], found: readonly (Located | null)[], base: readonly string[], carriers: readonly string[]): Located | null {
  const code = writtenCountry(locations[index]);
  const own = found[index];
  const text = locations[index]?.trim();
  if (!code || !text || own?.place.precision !== 'city' || own.place.country === code || !ADMIN_CODES[own.place.country]?.[code]
    || (!base.includes(code) && base.includes(own.place.country))) return null;
  const others = found.flatMap((other, at) => (other && locations[at]?.trim() !== text ? [{ other, location: locations[at]!.trim(), written: writtenCountry(locations[at]) }] : []));
  const inCountry = (location: string) => cachedPlace(location.slice(0, -2).replace(/[\s,]+$/u, ''), [code], carriers);
  const either = (location: string) => { const town = inCountry(location); return town?.place.precision === 'city' && town.place.country === code; };
  if (!others.some(({ other, written }) => written === code && other.place.precision === 'city' && other.place.country === code)
    || others.some(({ other, location, written }) => other.place.country === own.place.country && !(written === code
      && ((other.thousands ?? 0) < NAMESAKE_THOUSANDS || either(location))))) return null;
  const town = inCountry(text);
  return town?.place.country === code ? { ...town, text: true } : countryPlace(gazetteer(), code, true);
}

/**
 * A region's name before a code that is its country's and also the state's of a town of that name: "ONTARIO, CA" is
 * the province or the city in California. The nearest scans before and after it tell: the region's country where one
 * is in it, else the town where one is in the state's country.
 */
function regionOrTown(index: number, locations: readonly (string | null | undefined)[], found: readonly (Located | null)[], carriers: readonly string[]): Located | null {
  const text = locations[index]?.trim() ?? '';
  const code = commaCode(text);
  const data = gazetteer();
  const own = found[index]?.place;
  // A town of the region's own country is settled: "Hamburg, DE".
  if (!code || !own || (own.country === code ? own.precision === 'city' : !ADMIN_CODES[own.country]?.[code])
    || !data.regions.get(nameKey(text.slice(0, -2)))?.some((region) => region.country === code)) return null;
  const around = [-1, 1].flatMap((step) => {
    for (let at = index + step; at >= 0 && at < found.length; at += step) if (found[at] && locations[at]?.trim() !== text) return [found[at]!.place.country];
    return [];
  });
  if (around.includes(code)) return own.country === code ? null : countryPlace(data, code, true);
  const owner = around.find((country) => ADMIN_CODES[country]?.[code]);
  const town = owner ? cachedPlace(text, [owner], carriers) : null;
  return town?.place.country === owner && town?.place.precision === 'city' ? town : null;
}

/**
 * A state's code alone ("NE") among scans in its country, on a parcel to that country: the state,
 * not the country its letters also name (Niger), when nothing puts the parcel in that country.
 * The nearest scans before and after it that name a place of their own ("OMAHA, NE", "GA, Buford")
 * are in the state's country; at either end of the history, the one beside it also writes that
 * state after its town, or the parcel was in that country already and another scan names one of its
 * states alone too: "CA" after "TX" is California, not Canada.
 */
function stateAlone(index: number, locations: readonly (string | null | undefined)[], found: readonly (Located | null)[], base: readonly string[],
  destination: string | null | undefined): Located | null {
  const code = locations[index]?.trim() ?? '';
  const own = found[index];
  if (!destination || !ADMIN_CODES[destination]?.[code] || base.includes(code)) return null;
  if (own?.place.precision !== 'country' || own.place.region || own.place.country !== code) return null;
  if (found.some((other, at) => other?.place.country === code && locations[at]?.trim() !== code)) return null;
  const beside = (step: number): { other: Located; location: string } | null => {
    for (let at = index + step; at >= 0 && at < found.length; at += step) {
      const other = found[at];
      const location = locations[at]?.trim() ?? '';
      if (other && location && !/^[A-Z]{2,3}$/.test(location)) return { other, location };
    }
    return null;
  };
  const around = [beside(-1), beside(1)].filter((entry): entry is { other: Located; location: string } => entry !== null);
  if (around.some(({ other }) => other.place.country !== destination)) return null;
  const before = found.slice(0, index).filter((other) => other !== null).at(-1);
  const statesAlone = before?.place.country === destination && found.some((other, at) => other?.place.country === destination
    && other.place.region !== undefined && other.place.region === locations[at]?.trim() && other.place.region !== code);
  if (around.length < 2 && !statesAlone && !around.some(({ other, location }) => commaCode(location) === code && writesState(location, other))) return null;
  const inState = countryPlace(gazetteer(), destination, true);
  return inState && { ...inState, place: { ...inState.place, region: code } };
}

/**
 * The town a scan names alone ("HOLCOMB"), as another scan of the parcel writes it with its state or
 * postcode ("HOLCOMB, MS 38940"), when they all write one town of that name.
 */
function sameTown(index: number, locations: readonly (string | null | undefined)[], found: readonly (Located | null)[]): Located | null {
  const text = locations[index]?.trim() ?? '';
  const key = nameKey(text);
  if (key.length < 4 || /[^\p{L}\s.'’-]/u.test(text)) return null;
  const written = found.flatMap((other, at) => {
    const [, town, rest] = /^([^,]+),\s*(\S.*)$/u.exec(locations[at]?.trim() ?? '') ?? [];
    return other?.text && other.place.precision === 'city' && !other.twins && rest && nameKey(town!) === key ? [other] : [];
  });
  const [town] = written;
  const far = ({ place }: Located) => distanceKm(place.latitude, place.longitude, town!.place.latitude, town!.place.longitude) > PART_OF_NAME_KM;
  const own = found[index];
  return town && !written.some(far) && (own?.place.precision !== 'city' || far(own)) ? town : null;
}

/**
 * The country whose state a code written as a country's names, on a parcel nothing puts in the
 * country of that code: "EXAMPLE TOWN, MG" or "EXAMPLE TOWN - AM" on a parcel to Brazil is in
 * Minas Gerais or Amazonas, not Madagascar or Armenia. A town known in the country of that code
 * ("MADRID, ES") is found first.
 */
function writtenStateCountry(data: Gazetteer, code: string, context: readonly string[]): string | undefined {
  return context.includes(code) ? undefined : stateCountry(data, code, context);
}

function countryPlace(data: Gazetteer, country: string, text: boolean): Located | null {
  const area = data.countries.get(country);
  return area ? { text, place: { latitude: area.latitude, longitude: area.longitude, precision: 'country', country, name: area.name } } : null;
}

/**
 * The airport a field names by the words of its name, with a word that says it is one, when no
 * town has them: "O Hare Airport" is Chicago's, though Halle is also called Hare, and "Boston
 * Airport" no airport of Manchester-Boston. Only a name of two words or six letters one airport has.
 */
function airportByName(data: Gazetteer, field: string, country: string | null): Airport | null {
  const keys = tokens(field).map((token) => token.key);
  if (!keys.some((key) => AIRPORT_WORDS.has(key))) return null;
  const name = keys.filter((key) => !AIRPORT_WORDS.has(key) && !AIRPORT_NAME_WORDS.has(key)).join(' ');
  if (!name.includes(' ') && name.length < 6) return null;
  if (!data.airportNames.size) {
    for (const airport of data.airports.values()) {
      const town = new Set(nameKey(airport.town).split(' '));
      const own = nameKey(airport.name).split(' ').filter((word) => word && !AIRPORT_NAME_WORDS.has(word) && !town.has(word)).join(' ');
      if (own) data.airportNames.set(own, [...data.airportNames.get(own) ?? [], airport]);
    }
  }
  const named = data.keys.has(name) ? [] : (data.airportNames.get(name) ?? []).filter((airport) => !country || airport.country === country);
  return named.length === 1 ? named[0]! : null;
}

/** The one airport of a town with its country's name, where the text has only the words of an airport beside that name. */
function countryAirport(data: Gazetteer, country: string, rest: string): Airport | null {
  const keys = tokens(rest).map((token) => token.key);
  if (!keys.some((key) => AIRPORT_WORDS.has(key)) || !keys.every((key) => AIRPORT_WORDS.has(key) || AIRPORT_NAME_WORDS.has(key))) return null;
  const airports = [...data.airports.values()].filter((airport) => airport.country === country && trackingPlace(airport.town).country === country);
  return airports.length === 1 ? airports[0]! : null;
}

/**
 * The airport a scan names, near the town it names: by its code in brackets
 * ("Frankfurt Airport (FRA)"), by its own name ("LONDON-HEATHROW", "Chicago O Hare",
 * "LONDON - GATWICK", "Narita Airport, Tokyo"), or as the one airport of
 * the town when the text says airport ("LIEGE AIRPORT"). `text` is the location without
 * the country it names, `field` the part of it the town was read from: in "Soyapango,
 * San Salvador" the region is no airport.
 */
function airportFor(data: Gazetteer, text: string, field: string, town: Candidate, written: string, country: string | null): Airport | null {
  const words = new Set(tokens(text).map((token) => token.key));
  const fieldWords = new Set(tokens(field).map((token) => token.key));
  const townWords = new Set([...nameKey(written).split(' '), ...nameKey(town.name).split(' ')]);
  const within = (km: number) => [...data.airports.values()].filter((airport) => (!country || airport.country === country)
    && distanceKm(town.latitude, town.longitude, airport.latitude, airport.longitude) <= km);
  const nearby = within(AIRPORT_MAX_KM);
  for (const [, code] of text.matchAll(/\(([A-Z]{3})\)/g)) {
    const named = nearby.find((airport) => airport.code === code);
    if (named) return named;
  }
  // "Chicago O Hare": the words of its own name, together.
  const fieldName = ` ${tokens(field).map((token) => token.key).filter((word) => !AIRPORT_NAME_WORDS.has(word)).join(' ')} `;
  const distinct = nearby.filter((airport) => {
    const own = airportOwnWords(airport, townWords);
    return own.some((word) => word.length >= 5 && fieldWords.has(word))
      || (own.join('').length >= 4 && fieldName.includes(` ${own.join(' ')} `));
  });
  if (distinct.length === 1) return distinct[0]!;
  // A part of the text that is an airport's own name and no town's ("GATWICK", where "Baiyun" is
  // a district), or names it with a word that says it is one ("Narita International Airport"),
  // comes before the airport that serves the town.
  const parts = text.split(/[,;|()]|\s+-\s+/).map((part) => {
    const keys = tokens(part).map((token) => token.key);
    const name = keys.filter((key) => !AIRPORT_WORDS.has(key) && !AIRPORT_NAME_WORDS.has(key) && !townWords.has(key)).join(' ');
    return { name, worded: keys.some((key) => AIRPORT_WORDS.has(key)) };
  }).filter((part) => part.name.length >= 4 && (part.worded || !data.keys.has(part.name)));
  const named = within(parts.some((part) => part.worded) ? NAMED_AIRPORT_MAX_KM : AIRPORT_MAX_KM).filter((airport) => {
    const own = airportOwnWords(airport, townWords).join(' ');
    const served = nameKey(airport.town.split(/[,(]/)[0]!);
    return parts.some((part) => (own.length >= 4 && part.name === own) || (part.worded
      && ((own.length >= 4 && ` ${part.name} `.includes(` ${own} `)) || part.name === served)));
  });
  if (named.length === 1) return named[0]!;
  if (![...words].some((word) => AIRPORT_WORDS.has(word))) return null;
  const serving = nearby.filter((airport) => [...townWords].some((word) => word.length >= 3
    && ` ${nameKey(airport.name)} ${nameKey(airport.town)} `.includes(` ${word} `)));
  return serving.length === 1 ? serving[0]! : null;
}

/**
 * The words of an airport's name that tell it from the others, without the scan's town and the
 * town it serves before them: "Seoul Gimpo" is Gimpo, and "INCHEON NEAR SEOUL" not there.
 * An airport named after its town alone has none: "Kaunas" is the town.
 */
function airportOwnWords(airport: Airport, townWords: ReadonlySet<string>): string[] {
  const served = new Set(nameKey(airport.town.split(/[,(]/)[0]!).split(' '));
  const words = nameKey(airport.name).split(' ').filter((word) => word && !AIRPORT_NAME_WORDS.has(word));
  while (words.length > 1 && served.has(words[0]!)) words.shift();
  return words.every((word) => served.has(word)) ? [] : words.filter((word) => !townWords.has(word));
}

// GOFO's Italian depots by their province, "GOFO-MI", and its French partners' by department and letters, "75-ABC".
const GOFO_ITALY_DEPOT = /^GOFO-([A-Z]{2})$/;
const GOFO_FRANCE_DEPOT = /^(0[1-9]|1\d|2[1-9AB]|[3-8]\d|9[0-5])-[A-Z]{3}$/;
const ITALIAN_PROVINCES: ReadonlySet<string> = new Set(subdivisionData.regions.IT.split(' '));

/** A GOFO depot on a parcel in its country: Italy or France, with the province or department in `region`. */
function gofoDepotPlace(data: Gazetteer, text: string, countries: readonly string[]): Located | null {
  const province = countries.includes('IT') ? GOFO_ITALY_DEPOT.exec(text)?.[1] : undefined;
  const department = !province && countries.includes('FR') ? GOFO_FRANCE_DEPOT.exec(text)?.[1] : undefined;
  const region = province && ITALIAN_PROVINCES.has(province) ? province : department;
  const country = region ? countryPlace(data, province ? 'IT' : 'FR', true) : null;
  return country && { ...country, place: { ...country.place, region } };
}

const round = (value: number) => Math.round(value * 1000) / 1000;

// J&T Express Germany's depots, by the state they are in and a number: "C.BAY018" and "BAY018" are Bavaria's, not in a town called Bay.
const GERMAN_DEPOT = /^(?:C\.[A-Z]{3}|BAY)\d{3}$/;
// The state of those letters, a usual German abbreviation of its name, by its ISO 3166-2 code.
const GERMAN_DEPOT_STATES: Readonly<Record<string, string>> = {
  BAW: 'BW', BAY: 'BY', BER: 'BE', HAM: 'HH', HES: 'HE', NDS: 'NI', NRW: 'NW', RLP: 'RP', SAR: 'SL', THU: 'TH',
};

/** Germany, in the state of a J&T Express Germany depot's letters, on a parcel in Germany: "C.NRW004" is in North Rhine-Westphalia. */
function germanDepotPlace(data: Gazetteer, text: string, countries: readonly string[]): Located | null {
  const state = countries.includes('DE') ? GERMAN_DEPOT_STATES[/^(?:C\.)?([A-Z]{3})\d{3}$/.exec(text)?.[1] ?? ''] : undefined;
  const germany = state ? countryPlace(data, 'DE', true) : null;
  return germany && { ...germany, place: { ...germany.place, region: state } };
}
// A station a carrier names by its town's airport code and a number: "BLQ 01", "NAP02".
const STATION = /^([A-Z]{3})[\s_-]?\d{1,2}$/;
// An airport's code and the word hub or warehouse, with the site's ZIP Code or not, "LAX HUB", "EWR-HUB", "ATL Warehouse 30300",
// or after the code of the gateway that sends it there, "EWR_PHL Warehouse", or before it what is done there, "Sorting ORD",
// or its country's code before it and the word gateway after it, "US ORD gateway", "US LAX gateway west".
const AIRPORT_HUB = /^(?:(?:[A-Z]{2,3}_)?([A-Z]{3})[\s_-]+(?:HUB|Hub|WAREHOUSE|Warehouse)(?:\s+\d{5})?|Sorting ([A-Z]{3}))$/;
const AIRPORT_GATEWAY = /^([A-Z]{2}) ([A-Z]{3}) [Gg]ateway(?: \p{L}+)?$/u;
// "ORD USPS ISC": USPS's international service centre at the airport its code names.
const USPS_SERVICE_CENTRE = /^([A-Z]{3}) USPS ISC$/;

// iMile's Italian stations, by the first letters of their town and a number, "ROM 07", "NAP01-Local".
const IMILE_ITALY_STATION = /^([A-Z]{3}) ?\d{2}(?:-Local)?$/;
// Those that reviews print with their town (https://it.trustpilot.com/reviews/6b2935b47a765e11ad0ddfa4,
// https://it.trustpilot.com/reviews/6b215ebff5fae31f54c31993, https://it.trustpilot.com/reviews/6b1676de5db5a7a25ee2d763).
const IMILE_ITALY_TOWNS: Readonly<Record<string, EventPlace>> = {
  ROM: { latitude: 41.893, longitude: 12.483, precision: 'city', country: 'IT', name: 'Roma' },
  ACI: { latitude: 41.783, longitude: 12.365, precision: 'city', country: 'IT', name: 'Roma', site: 'Acilia' },
  NAP: { latitude: 40.836, longitude: 14.249, precision: 'city', country: 'IT', name: 'Napoli' },
};
// Lines whose parcels iMile delivers, which copy its scans.
const IMILE_RELAYS: ReadonlySet<string> = new Set(['four-px', 'js-express', 'wanbexpress', 'yanwen', 'yunexpress']);
const deliveredByImile = (carriers: readonly string[]) => carriers.some((carrier) => carrier === 'imile' || IMILE_RELAYS.has(carrier));

/** The town of an iMile station in Italy whose letters reviews prove, on a parcel in Italy, ahead of an airport of those letters. */
function imileItalyStation(text: string, countries: readonly string[], carriers: readonly string[]): Located | null {
  const town = countries.includes('IT') ? IMILE_ITALY_TOWNS[IMILE_ITALY_STATION.exec(text)?.[1] ?? ''] : undefined;
  return town && deliveredByImile(carriers) ? { text: true, place: town } : null;
}

/**
 * The town of a station a carrier names by an airport's code and a number, as iMile names its
 * Italian ones ("BLQ 01" would be Bologna's), when the parcel is in the airport's country. A
 * bare code places nothing here, and neither does a code whose airport is in a country nothing puts
 * the parcel in: three letters are too often something else.
 */
function stationPlace(data: Gazetteer, text: string, countries: readonly string[], carriers: readonly string[]): Located | null {
  const airport = airportCode(data, STATION.exec(text)?.[1] ?? '');
  const town = airport && countries.includes(airport.country) ? airportTown(airport, carriers) : null;
  return town && { ...town, text: true };
}

/**
 * A county-level city, a county or a town a Chinese address names after the city found, in the
 * same province and within 150 km of it: "浙江省金华市义乌市" is Yiwu, not Jinhua.
 */
function countyIn(
  data: Gazetteer, list: readonly Phrase[], found: { place: Candidate; text: string; end: number }, carriers: readonly string[],
): { place: Candidate; text: string } | null {
  if (!/\p{Script=Han}市$/u.test(found.text)) return null;
  for (const phrase of list) {
    if (phrase.start < found.end || !/\p{Script=Han}[市县镇乡鎮鄉]$/u.test(phrase.text)) continue;
    const town = candidates(data, phrase.key, carriers).find((place) => place.country === found.place.country
      && place.admin1 === found.place.admin1 && !place.hub
      && distanceKm(place.latitude, place.longitude, found.place.latitude, found.place.longitude) <= COUNTY_MAX_KM);
    if (town) return { place: town, text: phrase.text };
  }
  return null;
}

/**
 * Carriers that track an air waybill on an airline's or its agent's tracker, which names each station by its airport
 * code alone: an airline's cargo arm, such as Turkish Cargo, or a sales agent's tracker of the airlines it books.
 */
const AIR_CARGO_CARRIERS: ReadonlySet<string> = new Set([
  'aerolineas-argentinas-cargo', 'aeromexico-cargo', 'air-arabia-cargo', 'air-europa-cargo', 'air-france-klm-cargo', 'air-india-cargo',
  'airasia-cargo', 'alaska-air-cargo', 'aloha-air-cargo', 'asiana-cargo', 'astral-aviation', 'atlas-air-cargo',
  'avianca-cargo', 'cargolux', 'cathay-cargo', 'china-airlines-cargo', 'citilink-cargo', 'copa-airlines-cargo',
  'emirates-skycargo', 'ethiopian-cargo', 'etihad-cargo', 'fits-cargo', 'garuda-indonesia-cargo', 'gulf-air-cargo',
  'hainan-airlines-cargo', 'iag-cargo', 'icasa-cargo', 'kalitta-air', 'kenya-airways-cargo', 'korean-air-cargo',
  'kuwait-airways-cargo', 'latam-cargo', 'lot-cargo', 'lufthansa-cargo', 'northern-air-cargo', 'qantas-cargo',
  'qatar-airways-cargo', 'saudia-cargo', 'silk-way-west', 'skyworld-air-cargo', 'southwest-cargo', 'srilankan-cargo',
  'swiss-worldcargo', 'tap-cargo', 'thai-airways-cargo', 'turkish-cargo', 'united-airlines-cargo',
  'virgin-atlantic-cargo', 'virgin-australia-cargo', 'westjet-cargo',
]);

/**
 * The airport of an IATA code as carriers write one: three capitals that are no facility word ("HUB").
 * "USA" is the country, not the airport of Concord in North Carolina.
 */
function airportCode(data: Gazetteer, code: string): Airport | undefined {
  return /^[A-Z]{3}$/.test(code) && code !== 'USA' && !FACILITY_WORDS.has(code.toLowerCase()) ? data.airports.get(code) : undefined;
}

/** Lines that copy SwiftX's scans into their own record, in SwiftX's words: on a parcel in the United States, SwiftX's sites in `hubs.json` are theirs too. */
const SWIFTX_RELAYS: ReadonlySet<string> = new Set([
  'benben', 'cne', 'dhlink', 'huahan', 'jcex', 'js-express', 'kun-express', 'pwb', 'rongding', 'shengao', 'sxw-express',
  'techlink', 'wanbexpress', 'yilong-logistics',
]);

/**
 * A carrier's own site in `hubs.json` by its whole name, with its town and point. A hub's or a warehouse's ZIP Code
 * can follow the name: "LAX HUB 91752" is SwiftX's "LAX HUB".
 */
function ownSiteOf(text: string, countries: readonly string[], carriers: readonly string[]): Hub | undefined {
  const own = countries.includes('US') && carriers.some((carrier) => SWIFTX_RELAYS.has(carrier)) ? [...carriers, 'swiftx'] : carriers;
  const name = AIRPORT_HUB.test(text) ? text.replace(/\s+\d{5}$/, '') : text;
  return HUBS.get(nameKey(name))?.find((hub) => hub.town && hub.latitude !== undefined && hub.longitude !== undefined
    && hub.carriers?.some((carrier) => own.includes(carrier)));
}

/** iMile Brazil's sites and drop-off points' prefixes, from its public map: `[state, town, latitude, longitude, district?]`. */
const IMILE_BRAZIL_SITES: Readonly<Record<string, readonly (string | number)[]>> = imileBrazil.sites;
const IMILE_BRAZIL_DROPS: Readonly<Record<string, readonly (string | number)[]>> = imileBrazil.drops;

/**
 * An iMile Brazil site by its code: a centre ("CDC-GU"), a transit point ("TP IMN", "CC IMN"), a first-mile station ("DS FM CLZ"), a
 * delivery station ("DS VAR"), or a drop-off point by its town's prefix ("Drop LUZ 1" is in São Paulo, not Luz in Minas Gerais).
 */
function imileBrazilSite(text: string): Located | null {
  const key = text.trim().replace(/\s+/g, ' ').toUpperCase();
  const [state, town, latitude, longitude, site] = IMILE_BRAZIL_SITES[key] ?? IMILE_BRAZIL_DROPS[/^DROP ([A-Z]{3})(?: \d+)?$/.exec(key)?.[1] ?? ''] ?? [];
  if (typeof town !== 'string' || typeof latitude !== 'number' || typeof longitude !== 'number') return null;
  return { text: true, place: { latitude, longitude, precision: 'city', country: 'BR', name: town, region: String(state),
    ...(typeof site === 'string' ? { site } : {}) } };
}

/** iMile Brazil's centres by the state they are in and a number: "RDC-SP2", "DC-MT2", "CDC-SP". */
const IMILE_BRAZIL_CENTRE = /^(?:CDC|R?DC)-([A-Z]{2})\d{0,2}$/;

/** The carriers' own site of which only the country is known: jiayou's "LAR", a port on the United States' Pacific coast and no airport. */
function countrySite(text: string, carriers: readonly string[]): Hub | undefined {
  return HUBS.get(nameKey(text))?.find((hub) => !hub.town && hub.carriers?.some((carrier) => carriers.includes(carrier)));
}

/**
 * The airport a scan names by its code, with words that say so: an airport word ("JFK
 * Airport", "JFK International Airport"), or the airport's own country or state after it
 * ("BNE, AU", "JFK, NY"). `rest` is the text without the country it names, `country` that
 * country. `worded` tells the first kind.
 */
function codedAirport(data: Gazetteer, rest: string, country: string | null): { airport: Airport; worded: boolean } | null {
  const [field = '', ...others] = rest.split(/[,;|()]|\s+-\s+/).map((part) => part.trim()).filter(Boolean);
  const words = field.match(/[\p{L}\p{N}]+/gu) ?? [];
  const airports = words.flatMap((word) => airportCode(data, word) ?? []);
  if (airports.length !== 1) return null;
  const [airport] = airports as [Airport];
  const keys = words.filter((word) => word !== airport.code).map(nameKey);
  if (!keys.every((key) => AIRPORT_WORDS.has(key) || AIRPORT_NAME_WORDS.has(key)) || (country && country !== airport.country)) return null;
  const worded = keys.some((key) => AIRPORT_WORDS.has(key));
  const region = others.length ? regionNear(airport.country, airport.latitude, airport.longitude) : null;
  // An operator in brackets says nothing against the airport: "MUC(DE-POST), DE".
  const operator = (other: string) => tokens(other).every((token) => FACILITY_WORDS.has(token.key) || token.key === airport.country.toLowerCase());
  // Or its code again, "LAX,LAX,US": the airport, then its city.
  if (!others.every((other) => other === airport.country || other === region || (country && other === airport.code) || operator(other))) return null;
  return worded || country || others.length ? { airport, worded } : null;
}

/** How many thousand people the largest town with an airport's code for its name has in the airport's country. */
function townThousands(data: Gazetteer, airport: Airport): number {
  const places = [data.keys.get(nameKey(airport.code)) ?? []].flat().map((entry) => entry < 0 ? ~entry : entry);
  return Math.max(0, ...places.filter((index) => data.codes[data.country[index]!] === airport.country).map((index) => data.population[index]!));
}

// iMile Mexico's sites, by an airport's code and a name, a station ("DS") or a hub: "TGZ-OCOSINGO FRA.DS", "HQ-MEX.DS".
const IMILE_MEXICO_SITE = /^(?:HQ-)?([A-Z]{3})(?:-\s*(.*?))?\s*(?:\.?PD)?\.(?:DS|HUB)$/;
// Words of its names that are no town: a franchise, a pick-up point, a counter to collect from, a number.
const IMILE_MEXICO_WORDS = /\b(?:FRA|OCURRE|PD)\b|\d+/gi;

// As far from its airport as a site's town can be in another state: Toluca, "MEX-Toluca.DS", is 60 km from Mexico City.
const IMILE_MEXICO_KM = 100;

/**
 * An iMile site in Mexico: the town its name gives, when it is in the state of the code's airport or near it ("TGZ-OCOSINGO
 * FRA.DS" is Ocosingo, in Chiapas), else the airport's town ("VER-Bruno Pagliai.HUB" is Veracruz). With a code no
 * Mexican airport has, a town of one name in Mexico, else Mexico: "SLC-San Antonio.HUB" is not in Texas.
 */
function imileMexicoSite(data: Gazetteer, text: string, carriers: readonly string[]): Located | null {
  const [, code, name] = IMILE_MEXICO_SITE.exec(text) ?? [];
  if (!code) return null;
  const airport = airportCode(data, code);
  const hub = airport?.country === 'MX' ? airportTown(airport, carriers) : null;
  const words = name?.replace(IMILE_MEXICO_WORDS, ' ').replace(/\s+/g, ' ').trim();
  const town = words ? locate(words, { countries: ['MX'], carriers }, false) : null;
  const state = (place: EventPlace) => regionNear('MX', place.latitude, place.longitude);
  const towns = town ? [town.place, ...town.twins ?? []].filter((place) => place.country === 'MX' && place.precision === 'city') : [];
  // Of towns that share the name, the one in the airport's state, then one near it; with no airport, only a name no other town has.
  const named = town && (hub ? towns.find((place) => state(place) === state(hub.place)) ?? towns.find((place) =>
    distanceKm(place.latitude, place.longitude, hub.place.latitude, hub.place.longitude) <= IMILE_MEXICO_KM) : !town.twins?.length && town.place.country === 'MX' && town.place.precision === 'city' ? town.place : undefined);
  return named ? { place: named, text: true } : hub ? { place: hub.place, text: true } : countryPlace(data, 'MX', true);
}

// iMile Australia's partner depots, by an airport's code: "MEL CSP 3", "ADL DS".
const IMILE_AUSTRALIA_DEPOT = /^([A-Z]{3}) (?:CSP \d+|DS)$/;

/** An iMile partner depot in Australia, in the town of the Australian airport its code names. */
function imileAustraliaDepot(data: Gazetteer, text: string, carriers: readonly string[]): Located | null {
  const airport = airportCode(data, IMILE_AUSTRALIA_DEPOT.exec(text)?.[1] ?? '');
  const town = airport?.country === 'AU' ? airportTown(airport, carriers) : null;
  return town && { place: town.place, text: true };
}

/** The country a text names by its three-letter code alone ("ITA"), on a parcel in that country. */
function countryCodePlace(data: Gazetteer, text: string, countries: readonly string[]): Located | null {
  const country = /^[A-Z]{3}$/.test(text) ? COUNTRY_CODES.get(text) : undefined;
  const area = country && countries.includes(country) ? data.countries.get(country) : undefined;
  return area ? { text: true, place: { latitude: area.latitude, longitude: area.longitude, precision: 'country', country: country!, name: area.name } } : null;
}

/** The town an airport serves, by `named` or the name OurAirports gives it ("Sydney (Mascot)"), when it lies within 60 km. */
function airportTown(airport: Airport, carriers: readonly string[], named = airport.town): Located | null {
  const town = locate(named, { countries: [airport.country], carriers }, false);
  // Of towns that share the name, the airport's.
  const place = town && [town.place, ...town.twins ?? []].find((place) => place.precision === 'city' && place.country === airport.country
    && distanceKm(place.latitude, place.longitude, airport.latitude, airport.longitude) <= AIRPORT_MAX_KM);
  return town && place ? { ...town, place, twins: undefined } : null;
}

/**
 * A scan at an airport: the airport's point, under the name of the city it serves, which can lie apart from its town: PVG is
 * Shanghai, not Pudong.
 */
function atAirport(airport: Airport, carriers: readonly string[]): Located | null {
  const code = `${airport.country}${airport.code}`;
  const town = airportTown(airport, carriers, OFFICE_LOCATIONS.get(code) ?? AIRPORT_CITIES.get(code));
  return town && {
    ...town, text: true,
    place: { ...town.place, latitude: round(airport.latitude), longitude: round(airport.longitude), site: airport.name },
  };
}

// UPU offices of exchange whose code names a UN/LOCODE location that no airport of their country
// has, by that location's name: "FRROIC" is the export office at Roissy-en-France, "DEROUA"
// Rodgau's parcel centre, "USCHIA" Chicago's, by a code that names the city, not an airport.
const OFFICE_LOCATIONS = new Map([
  ['FRROI', 'Roissy-en-France'], ['DEROU', 'Rodgau'], ['GBLAL', 'Langley'], ['PTRDM', 'Rio de Mouro'],
  ['JEJER', 'Saint Helier'], ['USCHI', 'Chicago'], ['USNYC', 'New York'], ['BRSAO', 'São Paulo'], ['RUMOW', 'Moscow'],
  ['ARBUE', 'Buenos Aires'], ['CAYTO', 'Toronto'], ['CNBJS', 'Beijing'], ['JPOSA', 'Osaka'], ['KRSEL', 'Seoul'], ['NLHAG', 'The Hague'],
  ['NLHFD', 'Hoofddorp'], ['UAIEV', 'Kyiv'], ['USJEC', 'Jersey City'], ['SESTO', 'Stockholm'],
  ['ADALV', 'Andorra la Vella'], ['ALTIA', 'Tirana'], ['AZBAK', 'Baku'], ['BABNX', 'Banja Luka'], ['BRRIO', 'Rio de Janeiro'], ['CAMTR', 'Montréal'],
  ['CAVAN', 'Vancouver'], ['FJSUV', 'Suva'], ['FRPAR', 'Paris'], ['GBLON', 'London'], ['IDJKT', 'Jakarta'], ['ITMIL', 'Milan'], ['ITROM', 'Rome'],
  ['JPTYO', 'Tokyo'], ['KGFRU', 'Bishkek'], ['KHPNH', 'Phnom Penh'], ['KZAST', 'Astana'], ['LIVDZ', 'Vaduz'], ['LYTIP', 'Tripoli'], ['MACAS', 'Casablanca'],
  ['MDKIV', 'Chisinau'], ['MNULN', 'Ulaanbaatar'], ['MWLLW', 'Lilongwe'], ['ROBUH', 'Bucharest'], ['RUMRV', 'Mineralnye Vody'], ['RUYEK', 'Yekaterinburg'],
  ['SILJU', 'Ljubljana'], ['SMSAI', 'San Marino'], ['SNDKR', 'Dakar'], ['UGKLA', 'Kampala'], ['USDTT', 'Detroit'],
  ['USWAS', 'Washington'], ['UYMVD', 'Montevideo'],
  // The city of an airport that lies in another town.
  ['AREZE', 'Buenos Aires'], ['BELGG', 'Liège'], ['CNPVG', 'Shanghai'], ['CNSHA', 'Shanghai'], ['GRATH', 'Athens'], ['ITLIN', 'Milan'],
  ['ITMXP', 'Milan'], ['MYKUL', 'Kuala Lumpur'], ['PKISB', 'Islamabad'], ['ROOTP', 'Bucharest'], ['TWTPE', 'Taipei'], ['VNHAN', 'Hanoi'],
]);

// More of those cities, for a scan at the airport alone: a result names an office of exchange by the airport's own town.
const AIRPORT_CITIES: ReadonlyMap<string, string> = new Map([
  ['BEBRU', 'Brussels'], ['DELEJ', 'Leipzig'], ['FRLYS', 'Lyon'], ['FRMRS', 'Marseille'], ['FRTLS', 'Toulouse'], ['ITBGY', 'Bergamo'], ['JPNGO', 'Nagoya'],
]);

// Carriers of sea freight that name a scan's place by its UN/LOCODE alone, "DEBRV" for Bremerhaven.
const PORT_CODE_CARRIERS: ReadonlySet<string> = new Set(['hede-shipping', 'romocean', 'saco-shipping-line']);

/** The town of a UN/LOCODE, as an office of exchange's (`officePlace`), else its country. */
function portPlace(data: Gazetteer, text: string, carriers: readonly string[]): Located | null {
  const country = /^([A-Z]{2})[A-Z0-9]{3}$/.exec(text)?.[1];
  if (!country || !data.countries.has(country)) return null;
  return officePlace(data, text, [country], carriers) ?? countryPlace(data, country, true);
}

/**
 * The town of a UPU office of exchange, by its code: its country, the code of its town's
 * airport or another UN/LOCODE location, and a letter for the office ("SCSEZA" is the
 * Seychelles' office by Mahé airport). The airport has to be in that country. Text that is a
 * town comes first: "ARUSHA" is no Argentinian office. bpost follows the code with that
 * country's name: "BEBRUA Belgium". A code whose location no list holds, or whose letters
 * another country's airport has, is in its country when the parcel is known to be there and
 * no town has its letters for a name: "BEDALE" is a small English town, not a Belgian office.
 * `stated` says that the text names a country after it.
 */
function officePlace(data: Gazetteer, text: string, context: readonly string[], carriers: readonly string[], stated = false): Located | null {
  // Also in brackets, and without the office's letter: "(USJFKA)", "BELGG".
  const bracketed = /^\((\w+)\)$/.exec(text)?.[1];
  const [, country, code, letter, named] = /^([A-Z]{2})([A-Z]{3})([A-Z0-9])?(?:\s+(\S.*?)(?:\s+\1)?)?$/.exec(bracketed ?? text) ?? [];
  if (!country || (named && nameKey(named) !== nameKey(data.countries.get(country)?.name ?? ''))) return null;
  const location = OFFICE_LOCATIONS.get(`${country}${code}`);
  // Any word has five letters: they are an office on a parcel in its country, else by a listed location, a country after them
  // or the brackets ("RUPEE" is not in Perm), and never when they are a town's name: "CAVAN" is Cavan, not Vancouver.
  if (!letter && !context.includes(country)
    && (!(location || bracketed || stated) || data.keys.has(nameKey(`${country}${code}`)))) return null;
  const airport = airportCode(data, code ?? '');
  const town = (location ? locate(location, { countries: [country], carriers }, false) : null)
    ?? (airport && airport.country === country ? airportTown(airport, carriers) : null);
  if (town) return town.place.country === country ? { ...town, text: true } : null;
  return letter && context.includes(country) && !data.keys.has(nameKey(text)) ? countryPlace(data, country, true) : null;
}

/**
 * The town of the Indian PIN code a scan ends with. A foreign airport's code, alone or
 * after its country's, names an office of exchange abroad ("Office - FRA 400051",
 * "Office - DEFRA …"): the PIN is then the Indian office's, not where the scan happened.
 */
/**
 * USPS places some scans only at a ZIP Code ("ZIP Code 60600", or "60600,60600" on a parcel
 * that may be in the US), and other carriers write the state or the country after it ("60600,
 * Illinois, US"): the town its first three digits are named for, when most of their codes are
 * that town's.
 */
function zipCodePlace(text: string, countries: readonly string[]): EventPlace | null {
  const prefix = /^ZIP Code (\d{3})\d{2}(?:-\d{4})?$/i.exec(text)?.[1]
    ?? /^(\d{3})\d{2}(?:-\d{4})?(?:,\s*[\p{L} .]+)?,\s*(?:US|USA|United States)$/u.exec(text)?.[1]
    ?? (countries.includes('US') ? /^(\d{3})(\d{2}),\s*\1\2$/.exec(text)?.[1] : undefined);
  if (!prefix) return null;
  zipPrefixes ??= (JSON.parse(readFileSync(ZIPCODES, 'utf8')) as { prefixes: Record<string, [string, string, number, number]> }).prefixes;
  const town = zipPrefixes[prefix];
  return town ? { latitude: town[2], longitude: town[3], precision: 'city', country: 'US', name: town[0] } : null;
}

function pinPlace(data: Gazetteer, text: string): EventPlace | null {
  const pin = /(?:^|\s)([1-8]\d{5})$/.exec(text)?.[1];
  // Russian, Chinese and other six-digit postcodes come with their own script.
  if (!pin || /[^\x20-\x7e]/.test(text)) return null;
  for (const [, prefix, code] of text.matchAll(/\b([A-Z]{2})?([A-Z]{3})\b/g)) {
    const airport = airportCode(data, code!);
    if (airport && airport.country !== 'IN' && (!prefix || prefix === airport.country)) return null;
  }
  pincodes ??= JSON.parse(readFileSync(PINCODES, 'utf8')) as Pincodes;
  const { ranges, towns } = pincodes;
  const value = Number(pin);
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const [first, last, town] = ranges[middle]!;
    if (value < first) high = middle - 1;
    else if (value > last) low = middle + 1;
    else {
      const [name, latitude, longitude] = towns[town]!;
      return { latitude, longitude, precision: 'city', country: 'IN', name };
    }
  }
  return null;
}

/**
 * The town of the British postcode a place ends with, where its district is: "SW1A 1AA" is in London, at Westminster.
 * No other country's postcodes are written so, but only a text that names no town is read by it.
 */
function britishPostcodePlace(text: string): EventPlace | null {
  const district = /(?:^|[\s,([])([A-Z]{1,2}\d[A-Z\d]?) ?\d[A-Z]{2}[\])]?$/i.exec(text)?.[1]?.toUpperCase();
  if (!district) return null;
  postcodeDistricts ??= (JSON.parse(readFileSync(GB_POSTCODES, 'utf8')) as { districts: Record<string, [string, number, number]> }).districts;
  const found = postcodeDistricts[district];
  const country = { IM: 'IM', JE: 'JE', GY: 'GG' }[/^[A-Z]+/.exec(district)![0]] ?? 'GB';
  return found ? { latitude: found[1], longitude: found[2], precision: 'city', country, name: found[0] } : null;
}

/** A sorting centre the table knows, by its number and the town its name starts with. */
function facilityPlace(text: string): EventPlace | null {
  const match = /^(.*\S)\s+(\d{6})$/.exec(text);
  const facility = match && FACILITIES.get(`CH:${match[2]}`);
  if (!facility || !`${nameKey(match[1]!)} `.startsWith(`${nameKey(facility.town)} `)) return null;
  const { latitude, longitude, country, town, name } = facility;
  return { latitude, longitude, precision: 'city', country, name: town, ...(name === town ? {} : { site: name }) };
}

/** The carrier's own point in place of the town's centre, when the two agree. */
function atPoint(place: EventPlace | null, point: EventPoint | null | undefined): EventPlace | null {
  if (!place || !point || place.precision !== 'city') return place;
  if (distanceKm(place.latitude, place.longitude, point.latitude, point.longitude) > POINT_MAX_KM) return place;
  return { ...place, latitude: point.latitude, longitude: point.longitude };
}

const pointCache = new Map<string, EventPlace | null>();

/**
 * The town at the carrier's own point, for a scan whose text names none ("SOCE", SPX's sorting centre by
 * Bangkok): the nearest town of some size, else the nearest of any, in one of the countries the parcel is
 * known to be in. A point in another country is as likely a mistake of the carrier's.
 */
function townAtPoint({ latitude, longitude }: EventPoint, countries: readonly string[]): EventPlace | null {
  const key = `${countries.join(',')}|${latitude}|${longitude}`;
  if (pointCache.has(key)) return pointCache.get(key)!;
  const data = gazetteer();
  let nearest: { index: number; distance: number; sized: boolean } | null = null;
  for (const country of new Set(countries)) {
    for (const index of countryPlaces(country)) {
      const distance = distanceKm(latitude, longitude, data.latitude[index]!, data.longitude[index]!);
      const sized = data.population[index]! >= UNCONFIRMED_MIN_THOUSANDS;
      if (distance > POINT_MAX_KM || (nearest && (nearest.sized === sized ? nearest.distance <= distance : nearest.sized))) continue;
      nearest = { index, distance, sized };
    }
  }
  const place: EventPlace | null = nearest && { latitude, longitude, precision: 'city',
    country: data.codes[data.country[nearest.index]!]!, name: data.names[nearest.index]! };
  if (pointCache.size >= CACHE_SIZE) pointCache.clear();
  pointCache.set(key, place);
  return place;
}

const cache = new Map<string, Located | null>();
const CACHE_SIZE = 20_000;

function cachedPlace(location: string | null | undefined, countries: readonly string[], carriers: readonly string[]): Located | null {
  const key = `${countries.join(',')}|${carriers.join(',')}|${location ?? ''}`;
  if (cache.has(key)) return cache.get(key)!;
  const place = locateGlossed(location, { countries, carriers });
  if (cache.size >= CACHE_SIZE) cache.clear();
  cache.set(key, place);
  return place;
}

/** Whether a carrier delivers in this one country and no other. */
function deliversOnlyIn(carrier: string, country: string): boolean {
  const countries = (CARRIER_DEFINITIONS as Record<string, { countries?: readonly string[] } | undefined>)[carrier]?.countries;
  return countries?.length === 1 && countries[0] === country;
}

/**
 * The countries of a carrier of few whose name opens a scan's place, as it names its offices: Estafeta's
 * "Estafeta Valencia" is an office in a town of Mexico, not Valencia in Spain or Venezuela. Empty otherwise.
 */
function officeCountries(text: string, carriers: readonly string[]): readonly string[] {
  const key = nameKey(text);
  for (const carrier of carriers) {
    const definition = (CARRIER_DEFINITIONS as Record<string, { displayName?: string; countries?: readonly string[] } | undefined>)[carrier];
    const name = definition?.displayName ? nameKey(definition.displayName) : '';
    const countries = definition?.countries ?? [];
    if (name && countries.length && countries.length <= HOME_COUNTRIES_MAX && key.startsWith(`${name} `)) return countries;
  }
  return [];
}

// Countries of a carrier's catalog entry that no scan of its tracker is in: Andreani's reads Argentina's network, whose
// branches in Paraná, Río Grande and Flores have namesakes in Brazil.
const UNREAD_COUNTRIES: Readonly<Record<string, readonly string[]>> = { andreani: ['BR'] };

/** The countries a carrier delivers in under its own name, home first, and its clock's. */
function carrierHomes(carrier: string): string[] {
  const definition = (CARRIER_DEFINITIONS as Record<string, { countries?: readonly string[]; timezone?: string } | undefined>)[carrier];
  if (!definition) return [];
  const countries = (definition.countries ?? []).filter((country) => !UNREAD_COUNTRIES[carrier]?.includes(country));
  const clock = definition.timezone ? timeZoneCountry(definition.timezone) : null;
  return [...(countries.length <= HOME_COUNTRIES_MAX ? countries : []), ...(clock ? [clock] : [])];
}

// Further codes a carrier's own wording or its next scan reads: SPX's Brazilian line at Quanzhou, "QZ", and THHY at Guangzhou.
const CARRIER_CITY_CODES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'spx-br': { QZ: 'Quanzhou', NN: 'Nanning' }, thhy: { GZ: 'Guangzhou' },
};
const CHINA = new Set(['CN', 'HK']);
const stateGroup = (country: string) => CHINA.has(country) ? 'CN' : country;

/** Whether a carrier is based in China or Hong Kong: its first country, or its catalog clock. */
function chinaBased(carrier: string): boolean {
  const definition = (CARRIER_DEFINITIONS as Record<string, { countries?: readonly string[]; timezone?: string } | undefined>)[carrier];
  const clock = definition?.timezone ? timeZoneCountry(definition.timezone) : null;
  return CHINA.has(definition?.countries?.[0] ?? '') || CHINA.has(clock ?? '');
}

/**
 * A scan's place as written, or, for a parcel a carrier based in China handles, the Chinese city its
 * bare two-letter code names ("SH", "SH, CN"), or its own code for one, unless the parcel goes to the country of that code.
 */
function chineseCityCodes(locations: readonly (string | null | undefined)[], carriers: readonly string[],
  destinationCountry: string | null | undefined): readonly (string | null | undefined)[] {
  const codes = Object.assign({}, carriers.some(chinaBased) ? CHINESE_CITY_CODES : {}, ...carriers.map((carrier) => CARRIER_CITY_CODES[carrier])) as Record<string, string>;
  const city = (location: string | null | undefined) => {
    const [, code, china] = /^([A-Z]{2})(,\s*CN)?$/.exec(location?.trim() ?? '') ?? [];
    return code && (china || code !== destinationCountry) ? codes[code] : undefined;
  };
  if (!locations.some(city)) return locations;
  return locations.map((location) => city(location) ?? location);
}

/**
 * Places for a parcel's scans, oldest first. A scan that names no country
 * borrows one from the scans around it, then the destination and the
 * carriers' home countries, so "Buchs" after "Zürich" stays in Switzerland.
 * A world city, or a town ten times larger than that country's namesake,
 * keeps its own place when it lies nearer the way between the scans around it.
 * A town only its name places, in a country nothing else puts the parcel in,
 * is a namesake and gets no place when it is thousands of kilometres off the
 * way between the scans around it, or, where the scans stop, that far from
 * them and from the parcel's countries, under a name other towns share,
 * without being a world city. A carrier's own point for a scan, or for
 * another scan with the same text, moves it from the town's centre to the
 * facility, if the two are within 30 km of each other. Given the scans'
 * stages and times, a scan the parcel was not at gets no place (see `awayScans`). A carrier based in
 * China writes some of its cities by a country's code (`chineseCityCodes`).
 */
export function placesForEvents(
  given: readonly (string | null | undefined)[],
  { destinationCountry, carrierCountries = [], carriers = [], points = [], stages = [], times = [] }: {
    destinationCountry?: string | null;
    carrierCountries?: readonly string[];
    /** The parcel's carriers by catalog id, the one delivering now first: their countries and their own hubs. */
    carriers?: readonly string[];
    /** The carrier's own point for each scan, where it gave one. */
    points?: readonly (EventPoint | null | undefined)[];
    /** Each scan's stage, such as `customs`. */
    stages?: readonly (string | null | undefined)[];
    /** When each scan happened, as an ISO 8601 time with its offset. */
    times?: readonly (string | null | undefined)[];
  } = {},
): (EventPlace | null)[] {
  const locations = chineseCityCodes(given, carriers, destinationCountry);
  const base = [...new Set([destinationCountry, ...carrierCountries, ...carriers.flatMap(carrierHomes)].filter((code): code is string => Boolean(code)))];
  const read = locations.map((location) => cachedPlace(location, base, carriers));
  // A carrier that writes a scan's place as a country's code alone ("US") writes its others so: Meest's
  // "NL" is the Netherlands, not Newfoundland in Canada, which it also serves. A code alone for the
  // state's own country ("AU" beside "SA") keeps the state.
  const codes = locations.map((location) => /^[A-Z]{2}$/.test(location?.trim() ?? '') ? location!.trim() : null);
  const countryCoded = read.some((found, index) => codes[index] && found?.place.precision === 'country' && !found.place.region
    && found.place.country === codes[index]);
  const coded = (found: Located | null, index: number): Located | null => {
    const code = codes[index];
    if (code && found?.place.region === code && found.place.country === destinationCountry
      && [index - 1, index + 1].every(at => read[at]?.place.precision === 'city'
        && read[at]?.place.country === destinationCountry && /(?:,|\s)\s*([A-Z]{2})(?:,?\s*\d{5}(?:-\d{4})?)?$/.exec(locations[at]?.trim() ?? '')?.[1] === code)) return found;
    return countryCoded && code && found?.place.region && found.place.country !== code && !codes.includes(found.place.country)
      ? countryPlace(gazetteer(), code, true) ?? found : found;
  };
  const codedPlaces = read.map(coded);
  // A carrier that writes its towns' states after them ("DENVER, CO") writes them all so: an unknown town
  // "EXAMPLE TOWN, CA" beside it is in California, though the parcel may be in Canada too.
  const statesWritten = codedPlaces.some((found, index) => writesState(locations[index], found));
  const written = statesWritten
    ? codedPlaces.map((found, index) => writtenState(index, locations, codedPlaces, base, carriers)
      ?? stateNamesake(index, locations, codedPlaces, base, carriers) ?? found) : codedPlaces;
  const looked = written.map((found, index) => stateAlone(index, locations, written, base, destinationCountry)
    ?? regionOrTown(index, locations, written, carriers) ?? countryNamesake(index, locations, written, base, carriers) ?? sameTown(index, locations, written) ?? found);
  // One that writes its towns' countries after them ("DUIVEN NL") writes them all so: an unknown town
  // "EXAMPLE TOWN LV" beside it is in Latvia, whatever countries the parcel is known to be in.
  if (!statesWritten && looked.some((found, index) => found?.place.precision === 'city' && writtenCountry(locations[index]) === found.place.country)) {
    looked.forEach((found, index) => {
      if (found && !found.text && found.place.precision === 'country' && writtenCountry(locations[index]) === found.place.country) looked[index] = { ...found, text: true };
    });
  }
  // A carrier can place some scans of an office and not others: they all share it.
  const pointAt = new Map<string, EventPoint>();
  locations.forEach((location, index) => {
    const point = points[index];
    if (location && point && !pointAt.has(location.trim())) pointAt.set(location.trim(), point);
  });
  // What holds a scan where it is: its own text, or a country the parcel is known to be in.
  const anchored = (found: Located | null): boolean => found !== null && (found.text || base.includes(found.place.country));
  const reach = (from: EventPlace, to: EventPlace) => from.precision === 'country'
    ? countryDistanceKm(from.country, to.latitude, to.longitude)
    : distanceKm(from.latitude, from.longitude, to.latitude, to.longitude);
  // The nearest scan before (`step` -1) or after another that `holds`.
  const nearest = (list: readonly (Located | null)[], index: number, step: number, holds: (entry: Located | null, at: number) => boolean): Located | null => {
    for (let at = index + step; at >= 0 && at < list.length; at += step) if (holds(list[at]!, at)) return list[at]!;
    return null;
  };
  // A bare airport code ("HKG") is the airport where the parcel's way bears it out: in a country the
  // parcel or the scans around it are in, within 300 km of one of those scans, or on the way between
  // them or on to the destination. A great cargo airport's code needs less. Otherwise it is no town nothing
  // confirms either ("CAN" is no Çan in Turkey). A town of 100,000 people keeps its name ("POA" is Poá), and a code that is also a country's,
  // where the parcel is ("CAN" on a parcel to Canada), may mean that country.
  const data = gazetteer();
  const holds = (found: Located | null, at: number) => found !== null && !airportCode(data, locations[at]?.trim() ?? '')
    && (found.text || found.place.precision === 'city');
  const airports = new Map<number, Located | null>();
  // An air cargo tracker's scans are the legs of the waybill's flights. Where every scan that names a place names an
  // airport by its code, a code whose leg arrives at or leaves an airport in a country the parcel is known to be in,
  // such as the airline's hub, is that airport: Turkish Cargo's YYZ before IST on a parcel to India is Toronto's.
  const flown = carriers.some((carrier) => AIR_CARGO_CARRIERS.has(carrier)) && locations.some((location) => location?.trim())
    && locations.every((location) => !location?.trim() || airportCode(data, location.trim()));
  // The nearest airport before (`step` -1) or after a scan's that is not its own.
  const leg = (index: number, step: number, airport: Airport): Airport | undefined => {
    for (let at = index + step; at >= 0 && at < locations.length; at += step) {
      const other = airportCode(data, locations[at]?.trim() ?? '');
      if (other && other.code !== airport.code) return other;
    }
    return undefined;
  };
  locations.forEach((location, index) => {
    const airport = airportCode(data, location?.trim() ?? '');
    const town = looked[index];
    if (airport && flown && [leg(index, -1, airport), leg(index, 1, airport)].some((other) => other && base.includes(other.country))) {
      const found = atAirport(airport, carriers);
      if (found) {
        airports.set(index, found);
        return;
      }
    }
    if (!airport || countrySite(airport.code, carriers) || (town?.place.precision === 'city' && (town.thousands ?? 0) >= NAMESAKE_THOUSANDS)) return;
    const before = nearest(looked, index, -1, holds)?.place;
    const after = nearest(looked, index, 1, holds)?.place;
    const around = [before, after].filter((other): other is EventPlace => Boolean(other));
    const countries = [...base, ...around.map((other) => other.country)];
    const country = COUNTRY_CODES.get(airport.code);
    if (country && country !== airport.country && countries.includes(country)) return;
    const found = atAirport(airport, carriers);
    const at = found?.place;
    const onWay = !at ? Infinity : before && after
      ? reach(before, at) + reach(after, at) - distanceKm(before.latitude, before.longitude, after.latitude, after.longitude)
      : before && destinationCountry
        ? reach(before, at) + countryDistanceKm(destinationCountry, at.latitude, at.longitude) - countryDistanceKm(destinationCountry, before.latitude, before.longitude)
        : Infinity;
    const cargo = CARGO_AIRPORTS.has(airport.code);
    if (at && (countries.includes(airport.country) || around.some((other) => reach(other, at) <= AWAY_DETOUR_KM)
      || onWay <= (cargo ? CARGO_AIRPORT_DETOUR_KM : AIRPORT_DETOUR_KM) || (cargo && onWay === Infinity))) {
      airports.set(index, found);
    } else if (!anchored(town ?? null)) airports.set(index, null);
  });
  const first = looked.map((found, index) => airports.has(index) ? airports.get(index)! : found);
  // The scans a town's name alone places, where the scans around them say it is a namesake.
  const namesakes = (list: readonly (Located | null)[]): Set<number> => {
    const found = new Set<number>();
    const lone = list.flatMap((entry, index) => entry && !anchored(entry) && entry.place.precision === 'city' ? [{ ...entry, index }] : []);
    // A name says where a town is when no other town shares it, or when it is a world city's.
    const known = (entry: { thousands?: number; shared?: boolean }) => !entry.shared || (entry.thousands ?? 0) >= WORLD_CITY_THOUSANDS;
    const judge = (entries: typeof lone, holds: (entry: Located | null, index: number) => boolean) => {
      for (const { place, index, ...entry } of entries) {
        const before = nearest(list, index, -1, holds)?.place;
        const after = nearest(list, index, 1, holds)?.place;
        const around = [before, after].filter((other): other is EventPlace => Boolean(other));
        if (around.some((other) => other.country === place.country)) continue;
        if (before && after) {
          const detour = reach(before, place) + reach(after, place) - distanceKm(before.latitude, before.longitude, after.latitude, after.longitude);
          if (detour > DETOUR_MAX_KM) found.add(index);
        } else if (base.length && !known(entry) && around.every((other) => reach(other, place) > LEAP_MAX_KM)
          && base.every((code) => countryDistanceKm(code, place.latitude, place.longitude) > LEAP_MAX_KM)) {
          found.add(index);
        }
      }
    };
    // Such a town stands among the scans that hold, and the towns around it are judged by it too.
    judge(lone.filter(known), anchored);
    judge(lone.filter((entry) => !known(entry)), (entry, index) => entry !== null
      && (anchored(entry) || (entry.place.precision === 'city' && known(entry) && !found.has(index))));
    return found;
  };
  // A namesake tells its neighbours nothing, and neither does a country guessed from a code nothing backs.
  const doubtful = namesakes(first);
  // Nor does a word of a longer name that matches a town: a Belgian shop's "BOUTIQUE CANDIE" on two scans is no Candia twice.
  const guessed = (found: Located) => Boolean(found.partOf) && (found.thousands ?? 0) < LARGE_CITY_THOUSANDS;
  const telling = (found: Located | null, index: number): boolean =>
    found !== null && !doubtful.has(index) && !guessed(found) && (found.text || found.place.precision === 'city');
  // Another scan of the same text says nothing of where that text is: a hub in Linden that two scans in a row name after
  // New York is not in New Jersey at the first and in Guyana at the second. Where that text is in a country the parcel is
  // known to be in, it does: PasarEX's "Bridgetown" after Miami is in Barbados, not in Ohio.
  const elsewhere = (location: string) => (found: Located | null, index: number): boolean =>
    telling(found, index) && (locations[index]?.trim() !== location.trim() || anchored(found));
  // The clocks the carrier states with its scans, and whether a town keeps one.
  const clocks = times.map(statedClock);
  const keepsClock = (place: EventPlace, clock: { at: number; offset: number }) => {
    const region = townRegion(place);
    return [placeTimeZone(place), ...region ? [regionZone(place.country, region), ...otherRegionZones(place.country, region)] : []]
      .some((zone) => zoneOffset(zone, clock.at) === clock.offset);
  };
  // A world city, or a town far larger than its namesake, keeps its own place over one in a
  // country the parcel is in when it lies nearer the way between the scans around it:
  // "Warsaw" between Lviv and New York is in Poland. At the end of a history the clock the carrier states for the scan
  // tells, where it states others for the rest: the last scan's "AMSTERDAM" at +01:00 is not in New York State.
  const ownPlace = (location: string, found: Located | null, index: number): Located | null => {
    if (!found || found.text || found.place.precision !== 'city') return found;
    const other = (entry: Located | null, at: number) => telling(entry, at) && locations[at]?.trim() !== location.trim();
    const before = nearest(first, index, -1, other)?.place;
    const after = nearest(first, index, 1, other)?.place;
    const alone = cachedPlace(location, [], carriers);
    if (!alone || alone.place.precision !== 'city' || alone.place.country === found.place.country) return found;
    const thousands = alone.thousands ?? 0;
    if (thousands < WORLD_CITY_THOUSANDS && (thousands < NAMESAKE_THOUSANDS || thousands < DOMINANT_TIMES * (found.thousands ?? 0))) return found;
    if (!before || !after) {
      const clock = clocks[index];
      return clock && clocks.some((stated) => stated && stated.offset !== clock.offset) && !keepsClock(found.place, clock) && keepsClock(alone.place, clock)
        ? alone : found;
    }
    const way = (place: EventPlace) => reach(before, place) + reach(after, place);
    return way(alone.place) < way(found.place) ? alone : found;
  };
  // A state the parcel's own scans write settles its town, whatever country the scans around it are in.
  const settled = locations.map((location, index) => {
    if (!location?.trim()) return null;
    if (airports.has(index) || looked[index] !== codedPlaces[index]) return first[index]!;
    const before = nearest(first, index, -1, elsewhere(location))?.place.country;
    const after = nearest(first, index, 1, elsewhere(location))?.place.country;
    const neighbours = [...new Set([before, after].filter((code): code is string => Boolean(code)))];
    // A station's code is an airport of the carrier's own country only while the parcel is there: iMile's "BAR 03" between
    // scans in Italy, copied by a carrier from China, is not Bo'ao's.
    if (STATION.test(location.trim()) && first[index] && first[index].place.country !== destinationCountry) {
      const other = (entry: Located | null, at: number) => telling(entry, at) && !STATION.test(locations[at]?.trim() ?? '');
      const around = [nearest(first, index, -1, other), nearest(first, index, 1, other)].flatMap((entry) => entry?.place.country ?? []);
      if (around.length && !around.includes(first[index].place.country)) return null;
    }
    if (!neighbours.length || neighbours.every((code) => base.includes(code))) return ownPlace(location, first[index]!, index);
    const own = first[index] ?? null;
    const near = coded(cachedPlace(location, [...neighbours, ...base.filter((code) => !neighbours.includes(code))], carriers), index);
    // A town with more than twice the people of its namesake near the other scans is where it is on both scans in a row that
    // name it: "Paris" twice after Los Angeles is in France, not in Texas.
    const again = ([-1, 1] as const).some((step) => nearest(first, index, step, telling) !== nearest(first, index, step, elsewhere(location)));
    if (again && own?.place.precision === 'city' && near && (own.thousands ?? 0) > 2 * (near.thousands ?? 0)) return own;
    return ownPlace(location, near ?? (telling(own, index) ? own : null), index);
  });
  // Of towns a country shares a name between, the one nearer the scans around it: "Kennington"
  // among London's scans. With no scan around to tell, none.
  const told = settled.map((found, index) => {
    if (!found?.twins) return found;
    const holds = (entry: Located | null, at: number) => telling(entry, at) && !entry!.twins && entry!.place.precision === 'city';
    const around = [nearest(settled, index, -1, holds)?.place, nearest(settled, index, 1, holds)?.place]
      .filter((other): other is EventPlace => Boolean(other));
    // Its country at least, where the text says it: "Example Park, US".
    if (!around.length) return trackingPlace(locations[index]!).country === found.place.country ? countryPlace(data, found.place.country, true) : null;
    const way = (place: EventPlace) => around.reduce((sum, other) => sum + distanceKm(place.latitude, place.longitude, other.latitude, other.longitude), 0);
    const [place] = [found.place, ...found.twins].sort((left, right) => way(left) - way(right));
    return { ...found, place: place!, twins: undefined };
  });
  // A carrier that states each scan's own offset tells a country's towns of one name apart by it:
  // "Lincoln" at -04:00 is not the city in Nebraska. It does when another of the parcel's towns
  // in that country keeps its own, different offset; one stating a single offset everywhere does not.
  // Where a country's zones follow its states, a town keeps any clock of its state. A town whose state the text writes is
  // that one whatever the clock: USPS's "HOUSTON, TX 77002" at the East Coast's.
  const keeps = (found: Located | null, at: number) => found !== null && found.place.precision === 'city'
    && ZONED_REGIONS.has(found.place.country) && clocks[at] !== null && keepsClock(found.place, clocks[at]!);
  const clocked = told.map((found, index) => {
    const clock = clocks[index];
    if (!found || !clock || found.region || found.place.precision !== 'city' || found.place.site || !ZONED_REGIONS.has(found.place.country)
      || keeps(found, index) || !told.some((other, at) => other?.place.country === found.place.country && keeps(other, at)
        && clocks[at]!.offset !== clock.offset)) return found;
    const fits = candidates(data, nameKey(found.place.name), carriers).filter((town) => !town.hub && town.country === found.place.country
      && keepsClock({ ...town, precision: 'city' }, clock));
    const other = (entry: Located | null, at: number) => entry?.place.precision === 'city' && locations[at]?.trim() !== locations[index]?.trim();
    const around = [nearest(told, index, -1, other)?.place, nearest(told, index, 1, other)?.place]
      .filter((place): place is EventPlace => Boolean(place));
    const way = (town: Candidate) => around.length
      ? around.reduce((sum, place) => sum + distanceKm(town.latitude, town.longitude, place.latitude, place.longitude), 0) : -town.thousands;
    const [town] = fits.sort((left, right) => way(left) - way(right));
    if (!town) return found;
    const name = /\p{Ll}/u.test(found.place.name) ? found.place.name : town.name;
    return { ...found, thousands: town.thousands, twins: undefined,
      place: { latitude: round(town.latitude), longitude: round(town.longitude), precision: 'city' as const, country: town.country, name } };
  });
  const dropped = namesakes(clocked);
  // Nor is a word of a longer name the town abroad it matches, in a country nothing else puts the parcel in, unless a
  // large city: Royal Mail's "Forest Road Post Office" is not in Forest, in Belgium.
  clocked.forEach((found, index) => {
    if (found && guessed(found) && !base.includes(found.place.country)
      && !clocked.some((other, at) => other?.place.country === found.place.country && !other.partOf && !dropped.has(at))) dropped.add(index);
  });
  // Nor is a shop in the town a word of its name matches when the towns around it are far from there, or tell nothing.
  clocked.forEach((found, index) => {
    if (!found?.shop || found.place.precision !== 'city') return;
    const other = (entry: Located | null, at: number) => entry?.place.precision === 'city' && !entry.shop && !dropped.has(at);
    const around = [nearest(clocked, index, -1, other), nearest(clocked, index, 1, other)];
    if (!around.some((entry) => entry && reach(entry.place, found.place) <= SHOP_MAX_KM)) dropped.add(index);
  });
  const known = [...new Set([...base, ...clocked.flatMap((found, index) => found?.text && !dropped.has(index) ? [found.place.country] : [])])];
  const places = locations.map((location, index) => {
    if (!location) return null;
    const point = points[index] ?? pointAt.get(location.trim());
    const place = dropped.has(index) ? null : atPoint(clocked[index]?.place ?? null, point);
    // The carrier's own point places a scan whose text names no town, or one only in a country nothing puts the parcel
    // in: SPX Indonesia's "Pinang Hub" is by Tangerang, not in Penang.
    if (!point || (place?.precision === 'city' && (known.includes(place.country) || place.latitude === point.latitude))) return place;
    const town = townAtPoint(point, place?.precision === 'country' ? [place.country] : place ? base : known);
    return town ?? place;
  });
  if (!stages.length) return oneName(data, places);
  const away = awayScans(places, stages, times, destinationCountry, carriers.some(chinaBased));
  return oneName(data, places.map((place, index) => away.has(index) ? null : place));
}

/**
 * One name for each town of a parcel, which a map would draw twice under two: of the spellings of one name, "Goiânia" and
 * "Goiania", and of the names of one point, "Warsaw" and "Warszawa", the gazetteer's own, then the one with its accents and
 * capitals, then the one most scans have.
 */
function oneName(data: Gazetteer, places: (EventPlace | null)[]): (EventPlace | null)[] {
  if (new Set(places.map((place) => place?.precision === 'city' ? place.name : '')).size < 2) return places;
  const rank = (place: EventPlace) => [
    candidates(data, nameKey(place.name), []).some((town) => !town.hub && !town.alternate && town.country === place.country
      && distanceKm(town.latitude, town.longitude, place.latitude, place.longitude) <= PART_OF_NAME_KM) ? 1 : 0,
    place.name.match(/[^\P{L}A-Za-z]/gu)?.length ?? 0,
    /\p{Ll}\p{Lu}|(?:^|[\s-])\p{Ll}{4}/u.test(place.name) ? 0 : 1,
    places.filter((other) => other?.name === place.name).length,
  ];
  const rename = (list: (EventPlace | null)[], group: (place: EventPlace) => string, near: number) => {
    const groups = new Map<string, EventPlace[]>();
    for (const place of list) {
      const towns = place?.precision === 'city' ? groups.get(group(place)) : null;
      if (towns && !towns.some(({ name }) => name === place!.name)) towns.push(place!);
      else if (place?.precision === 'city' && group(place) && !towns) groups.set(group(place), [place]);
    }
    return list.map((place) => {
      if (place?.precision !== 'city') return place;
      const named = (groups.get(group(place)) ?? []).filter((other) => distanceKm(place.latitude, place.longitude, other.latitude, other.longitude) <= near);
      if (named.length < 2) return place;
      const { name } = named.map((other) => ({ name: other.name, rank: rank(other) }))
        .reduce((best, other) => (other.rank.map((value, index) => value - best.rank[index]!).find(Boolean) ?? 0) > 0 ? other : best);
      return name === place.name ? place : { ...place, name };
    });
  };
  const spelled = rename(places, ({ country, name }) => `${country} ${nameKey(name).replaceAll(' ', '')}`, PART_OF_NAME_KM);
  return rename(spelled, ({ country, latitude, longitude, site }) => site ? '' : `${country} ${latitude} ${longitude}`, 0);
}
