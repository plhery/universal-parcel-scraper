import { alpha3Country } from '../../places/alpha3.js';
import { CHINESE_CITY_CODES } from '../../places/chineseCityCodes.js';
import { countryCode } from '../time/zones.js';
import { countryOfStep, stepInPlace } from './stepPlace.js';

// What a carrier's system writes where a scan has no place, in the wording four-px, Shouwu and Takesend relay, and
// the data centers of UniUni and Neighbour Express, where a shipper's notice is booked, an empty field's zero, and a
// post's code of three digits for a step without a place ("200" at Emirates Post).
const PLACEHOLDER = /^(?:null|undefined|unknown|n\/a|待补充|system|(?:uni|nb) data center|0+|\d{3})$/i;
// Labels lines put where a town belongs, alone or beside a town or a country: the delivery SwiftX's rows are filed at
// ("US, Example Town, Delivery Location"), whoever moves a parcel between airports ("IT, Linehaul Agent"), the platform's
// user ("US, SYSTEM"), InPost's name for one of its lockers, what a tracker shows a visitor who is not signed in, a line's
// name for the country it delivers in, Poste Italiane's kind of office without its town, the names YTO, PostNord and DHL
// in Poland give themselves, DPD France's kind of point, the systems that book Aramex's, Chronopost's and Latvijas
// Pasts's notices, Lietuvos pastas's counter without a clerk, "the carrier" ahead of the country it is in, J&T Express
// Germany's code for a site whose town the reply does not give (`jAndTGermanyTowns`) and J&T Express Australia's for a depot
// ("D.MEL000"), whose rows never name the town, JCEX's steps of customs in Pinyin ("clearance abroad finished"), and
// Thailand Post's office for a parcel in the air ("Air carrier").
const LABEL = new RegExp('^(?:null|undefined|unknown|n/a|system|delivery location|linehaul agent|inpost|available after logging in'
  + '|destination country|centro operativo postale|yto global|dhl parcel service|postnord|relais pickup|aramex update'
  + '|www\\.chronopost\\.fr(?: small)?|data import from mans pasts|self-service|the carrier|air carrier'
  + '|(?:[cd]\\.[a-z]{3}|bay)\\d{3}|(?:deng dai chu kou qing guan|(?:mu de guo|chu kou) qing guan wan cheng))$', 'i');
// SwiftX's code for one of its sites, alone, beside its town or ahead of it without a comma: "LA_IRV Warehouse",
// "EWR_BOS Warehouse, Example Town". An airport's code ("CVG Warehouse") says where the site is and stays.
const SITE = /^(?:[A-Z]{2,3}_[A-Z]{2,3}[ _]|(?:ORDC|MIADC) )Warehouse(?:\s+\d{5}(?:-\d{4})?$|\s+(?=\p{L})|$)/u;
// The country Ship24 writes in brackets after an American town: "Example Town, NJ, 00000, [US]".
const BRACKETED_COUNTRY = /(?<=[^\s,])\s*,\s*\[[A-Z]{2}\]$/;
// CNE's country ahead of its site: "CN.Example Airport - China".
const CNE_COUNTRY = /^CN\.(?=\p{L})/u;
// "from the operating site of" in Poste Italiane's sentence, taken for a part of the town: "dalla sede operativa di RHO (MI),IT".
const POSTE_SITE = /^dalla sede operativa di\s+(\S.*?)(?:\s*,\s*([A-Z]{2}))?$/i;
// The United States twice after a town, "Example Town IL USA US", and Canada ahead of one, "Canada/ON/Example Town".
const AMERICAN = /^(\S.*?)(?:\s+([A-Z]{2}))?\s+USA US$/;
const CANADIAN = /^Canada\/([A-Z]{2})\/(?=\S)(.+)$/;
// Paris's region, whose capital the line writes as an "l" or leaves small.
const ILE_DE_FRANCE = /^[lî]le-de-france\b/i;
// What stands between two names of a sentence, which a provider cuts out as the place of JS Express's scan at a pickup
// point: "】. Please collect your parcel promptly at 【".
const BETWEEN_NAMES = /^】/;
// The same delivery ahead of its town without a comma: "Delivery Location Example Town".
const LEADING_LABEL = /^delivery location\s+(?=\S)/i;
// A dash left where the place's second part is missing: "Example Airport -".
const TRAILING_DASH = /\s+[-–]\s*$/;
// The brackets a line writes for a state, left empty: "EXAMPLE TOWN()".
const EMPTY_BRACKETS = /\s*\(\s*\)$/;
// The state FedEx's page writes as a zero where a country has none: "EXAMPLE TOWN 0 SE".
const NO_STATE = /(?<=\p{L}) 0(?= [A-Z]{2}$)/u;
// A state and postcode a line writes twice: "Example Town, NJ 00000 NJ 00000".
const TWICE = /\b([A-Z]{2} \d{5}(?:-\d{4})?) \1$/;

// One place twice: "HONG KONG - HONG KONG", "Buenos Aires, Buenos Aires", an airport's code or a hub of several words copied
// after itself ("SZX SZX"). A town can be named so ("Pago Pago"), so one word of letters twice stays.
const PLACE_TWICE = /^(\S.{2,}?)(?:\s+-\s+|\s*,\s*)\1$/i;
const COPIED_PLACE = /^([A-Z]{3}|\S+[\s,]\S.*?|shenzhen) \1$/i;
// China in full after one of its places, "ZHEJIANG PROVINCE - THE PEOPLE'S REPUBLIC OF CHINA", and as DHL Paket writes it, "China VR".
const PEOPLES_REPUBLIC = /(?<=[,-] )(?:the )?people's republic of (?=china$)/i;
const CHINA_VR = /^China VR$/;
const MAINLAND = /^Mainland China, China$/i;

// ISO's remainder after a country's name, "Netherlands (Kingdom of the)", which the US post's rows give ahead of a town:
// "United States of America (the), EXAMPLE TOWN".
const COUNTRY_AHEAD = /^([^,()]+ \(the\)), (?=\p{L})(.+)$/u;
const COUNTRY_REMAINDER = / \((?:the|Kingdom of the)\)(?=$|[\s,])/g;
// China Post's offices of exchange, 国际互换局, by the first letters of their city's Chinese name, its province's ahead of it
// for some: "GZSGJHHJ", "AS-CDSGJHHJ", "China HZSGJHHJ (HZSGJHHJ)". ZSS is 长沙市, whose 长 can also be read "zhang".
const EXCHANGE_OFFICE = /^(?:[^,()]{0,12}[\s,-]\s*)?([A-Z]{2,6})GJHHJ(?:\s*\(\1GJHHJ\))?$/iu;
const EXCHANGE_CITIES = new Map([['BJ', 'Beijing'], ['CDS', 'Chengdu'], ['FZS', 'Fuzhou'], ['GDSSZS', 'Shenzhen'], ['GZS', 'Guangzhou'],
  ['HZS', 'Hangzhou'], ['NBS', 'Ningbo'], ['QDS', 'Qingdao'], ['SDSYTS', 'Yantai'], ['SHS', 'Shanghai'], ['ZSS', 'Changsha']]);
// The code of a post office in Brazil, "BRSC000", whose letters say no more than the country, and China Post's code for
// one of its handling sites.
const BRAZIL_OFFICE = /^BR[A-Z]{2}\d{3}$/;
const HANDLING_SITE = /^DFHW$/;
// J&T Express Australia's site for a large shipper's parcels, by its city's code: minutes later the parcel is at "BRISBANE-HUB".
const SHIPPER_SITE = /^(BNE|MEL)\.VIP$/;
const SHIPPER_CITIES = new Map([['BNE', 'Brisbane, AU'], ['MEL', 'Melbourne, AU']]);

/** A place written as a post's office code or a courier's site code: the city it stands for, the country, '' where it tells neither, or undefined for any other place. */
function officePlace(location: string): string | undefined {
  const place = location.trim(), exchange = EXCHANGE_OFFICE.exec(place)?.[1];
  if (exchange) return EXCHANGE_CITIES.get(exchange.toUpperCase()) ?? '';
  const city = SHIPPER_SITE.exec(place)?.[1];
  if (city) return SHIPPER_CITIES.get(city);
  return BRAZIL_OFFICE.test(place) ? 'Brazil' : HANDLING_SITE.test(place) ? '' : undefined;
}

// A partner post's facility ahead of its town, which FedEx International Connect's column cuts:
// "JERSEY POST LIMITED FACILITY, JERSEY F", "CANADA POST CORPORATION FACILITY, TORONTO-A".
const PARTNER_FACILITY = /^(?:JERSEY POST LIMITED|CANADA POST CORPORATION) FACILITY, ([A-Z][A-Z .]*?)(?: F|-A)?$/;
// Guangzhou's EMS centre, which NZ Post's column cuts.
const CUT_EMS = /^(GUANGZHOU) EM$/;
// Royal Mail's processing centre as a line copies it, "gb,psc example town".
const BRITISH_CENTRE = /^gb,\s*psc\s+([a-z][a-z ]*)$/i;
const capitalized = (town: string): string => town.toLowerCase().replace(/(?<![\p{L}'])\p{L}/gu, (letter) => letter.toUpperCase());

// Countries with a town of the same name: "Singapore, SG" is the town, which the map finds with its country.
const NAMED_AS_TOWN = new Set(['AD', 'DJ', 'GI', 'GT', 'HK', 'KW', 'LU', 'MC', 'MO', 'MX', 'PA', 'SG', 'SM', 'VA']);
const country = (text: string): string | null => countryCode(text) ?? alpha3Country(text);

/** A place that names one country twice ("Germany,DEU", "CN,China", "US, US") named once, by its name where it has one. */
function countryOnce(place: string): string {
  const [first, last, ...rest] = place.split(/[,，]/).map(part => part.trim());
  const code = first && last && !rest.length ? country(first) : null;
  if (!code || code !== country(last!)) return place;
  const named = [first!, last!].find(part => !/^[A-Z]{2,3}$/i.test(part));
  return named && named === first && /^[A-Z]{2}$/i.test(last!) && NAMED_AS_TOWN.has(code) ? place : named ?? first!;
}

/** Whether a scan's place names none: a word such as "null", only dashes or dots, or a piece of a sentence. */
export function namesNoPlace(location: string): boolean {
  const text = location.trim();
  return PLACEHOLDER.test(text) || LABEL.test(text) || BETWEEN_NAMES.test(text) || !/[\p{L}\p{N}]/u.test(text);
}

// The step at which a line from China takes a parcel in, as the software many of them share words it: "Arrived at the
// receiving point", 到达收货点. A place named there is the line's warehouse in China or Hong Kong.
const RECEIVING_POINT = /\breceiving point\b|收货点/i;
const CHINA = new Set(['CN', 'HK', 'MO', 'TW']);

/** Whether two letters written at a line's receiving point are its own code for a warehouse, though a country has them too: JCEX's "BT" is not Bhutan. */
export function warehouseCode(place: string, words: string): boolean {
  const code = place.trim();
  return /^[A-Z]{2}$/.test(code) && RECEIVING_POINT.test(words)
    && countryCode(code) !== null && !CHINA.has(code) && !Object.hasOwn(CHINESE_CITY_CODES, code);
}

/**
 * A scan's place as it is shown, or undefined when it names none: joined from parts, it keeps the parts it has (",,,CA" is
 * "CA") without the labels and site codes that name no place, and a country once. Of a step told there instead, the
 * country it names (`stepInPlace`).
 */
export function shownPlace(location: string): string | undefined {
  const step = stepInPlace(location);
  if (step) return countryOfStep(step);
  const whole = (officePlace(location) ?? location).replace(PARTNER_FACILITY, '$1').replace(CUT_EMS, '$1')
    .replace(BRITISH_CENTRE, (_, town: string) => `${capitalized(town)}, GB`).replace(COUNTRY_AHEAD, '$2, $1')
    .replace(COUNTRY_REMAINDER, '').replace(BRACKETED_COUNTRY, '').replace(CNE_COUNTRY, '')
    .replace(POSTE_SITE, (_, town: string, code?: string) => (code ? `${town}, ${code}` : town));
  const parts = whole.split(/[,，]/), read = parts.map(part => part.trim().replace(SITE, ''));
  const named = parts.flatMap((part, index) => !read[index] || LABEL.test(read[index]) ? [] : [read[index] === part.trim() ? part : read[index]]);
  const place = (named.length === parts.length && named.every((part, index) => part === parts[index]) ? whole : named.join(',').trim())
    .replace(LEADING_LABEL, '').replace(TRAILING_DASH, '').replace(EMPTY_BRACKETS, '').replace(NO_STATE, '').replace(TWICE, '$1')
    .replace(AMERICAN, (_, town: string, state?: string) => `${town}, ${state ? `${state}, ` : ''}US`)
    .replace(CANADIAN, '$2, $1').replace(ILE_DE_FRANCE, 'Île-de-France').replace(PLACE_TWICE, '$1').replace(COPIED_PLACE, '$1')
    .replace(PEOPLES_REPUBLIC, '').replace(CHINA_VR, 'China').replace(MAINLAND, 'China');
  return namesNoPlace(place) ? undefined : countryOnce(place);
}
