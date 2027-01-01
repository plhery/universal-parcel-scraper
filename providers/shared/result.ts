/**
 * What the universal providers share once a payload has been read: the
 * tracking-number guard, the text and notice filters, the event builders with
 * their timezone policy, and the result projection that sorts, deduplicates
 * and summarizes a history.
 *
 * The wording -> stage logic below is provider vocabulary (Ship24, 17TRACK
 * and Postal Ninja all render the same aggregated scans), not a
 * carrier status map. Its decisions retain their wording-rule provenance.
 */
import { REPEATED_TOWNS } from '../../generated/regionTowns.js';
import { DateTime } from 'luxon';
import { trackingLanguageStage } from '../../core/status/index.js';
import { countryCode, countryKeepsOffset, usStateTimeZone } from '../../core/time/index.js';
import { CHINESE_CITIES, CHINESE_PROVINCES } from './china.js';
import { deliveryForecastRemainder, englishReturnStage } from '../../core/status/language.js';
import { STAGES as CATALOG_STAGES, type Stage } from '#catalog';
import type { CarrierEvent, CarrierResult, CarrierStatus } from '../../core/result/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { InvalidInputError, NoHistoryError } from '../../core/errors/index.js';
import { PROGRESS } from '../../core/result/partial.js';
import { comparablePlace } from '../../core/result/repeats.js';
import { isPostiAbroadLabel } from '../../carriers/posti/identity.js';
import { isPostnordPlacelessName } from '../../carriers/postnord/identity.js';
import { isChronopostSender, isChronopostService } from '../../carriers/chronopost/identity.js';
import { withoutSiteNumber as withoutCttSiteNumber } from '../../carriers/ctt/place.js';
import { anPostWordingStage } from '../../carriers/an-post/status.js';
import { relayedWordingStage } from './relayedWordings.js';
import { CHRONOPOST_NOTIFICATION } from '../../carriers/chronopost/status.js';
import { chinaPostDestinationStage, chinaPostRelayedStage } from '../../carriers/china-post/status.js';
import { phlpostRelayedStage } from '../../carriers/phlpost/status.js';
import { depponRelayedStage } from '../../carriers/deppon/status.js';
import { postaShqiptareScanStage } from '../../carriers/posta-shqiptare/status.js';
import { ukrposhtaWordingStage } from '../../carriers/ukrposhta/status.js';
import { imileLabelledStage, imileSentenceStage } from '../../carriers/imile/status.js';
import { jetspeedStage } from '../../carriers/jetspeed/status.js';
import { zelerisScanStage } from '../../carriers/zeleris/status.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { sunYouWording } from '../../carriers/sunyou/identity.js';
import { withoutCarrierNote } from '../../carriers/aliexpress/status.js';
import { isUspsRedeliveryReminder } from '../../carriers/usps/status.js';
import { ESTIMATE as FLIGHT_ESTIMATE } from '../../carriers/tsjy/status.js';
import { FLIGHT_BOOKED as DHLINK_FLIGHT } from '../../carriers/dhlink/status.js';
import { BOOKED_OPTION as DHL_BOOKED_OPTION } from '../../carriers/dhl/status.js';
import { flightBooked as intelValleyFlight } from '../../carriers/intel-valley/status.js';
import { FLIGHT_BOOKED as MAYIYINFU_FLIGHT } from '../../carriers/mayiyinfu/status.js';

export type UniversalSource = '17TRACK' | 'Postal Ninja' | 'Ship24' | 'Track718' | 'Track123' | 'Ordertracker' | 'UPU';
const STAGES: Record<string, Stage> = {
  InfoReceived: 'registered', InTransit: 'in_transit', AvailableForPickup: 'ready_for_pickup',
  OutForDelivery: 'out_for_delivery', DeliveryFailure: 'failed_attempt', Delivered: 'delivered',
};

/**
 * The number a provider is asked about: four to forty letters and digits with a digit among them, or six to forty
 * letters alone, as an order id a reader adds that no carrier's rule claims. Detection never reads letters alone
 * from text, so such a number comes only from a consumer that stored it as typed.
 */
export const PROVIDER_NUMBER = /^(?:(?=.*\d)[A-Z0-9]{4,40}|[A-Z]{6,40})$/;

/** The number in capitals without spaces, dots or hyphens; an `InvalidInputError` unless it fits `PROVIDER_NUMBER`. */
export function numberOf(raw: string): string {
  const number = raw.toUpperCase().replace(/[\s.-]/g, '');
  if (!PROVIDER_NUMBER.test(number)) throw new InvalidInputError('Tracking', 'Invalid tracking number');
  return number;
}

export function text(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
}

// A provider's check of the number against the length of a carrier it guessed: "You made a typo when entering the number.
// One more digit is needed, there must be 10 digits.", or "There is a mistake in the tracking number. One more digit is
// needed, Colissimo tracking ID must have 13 characters, you have entered only 12." It says nothing of the parcel.
const NUMBER_TYPO = /^(?:you made a typo when entering|there is a mistake in) the (?:tracking )?number\b|^(?:one|two|three|\d{1,2}) more digits? (?:is|are) needed\b|\bthere must be \d{1,2} digits\b|\btracking id must have \d{1,2} characters\b/i;

// Universal sites mix carrier events with UI notices and data updates. Notices must not
// manufacture a shipment timestamp or make an electronic announcement look like movement.
// The drop-off place or delivery day a recipient books with Hermes, which Hermes keeps out of
// its own history, is a notice too.
// DHL's detail line "Keine weiteren Details erforderlich" ("no further details required"),
// which a provider relays as a row of its own beside DHL's scans, says nothing either.
// Nor do the emails and texts XDP sends, which its own tracker leaves out, as 17TRACK relays
// them: "Manifested but not collected email sent to" and the person's name, "Collect SMS alert sent".
// DPD Portugal's note that it set an expected delivery day (its code 714), dated then and naming no
// day, which its own adapter leaves out, says nothing either. Nor does TForce Logistics' "Expected By", its estimate,
// which 17TRACK relays as a scan at the hour estimated. Nor does a receiving option the recipient
// booked with DHL, which DHL leaves out of its history (`DHL_BOOKED_OPTION`): "A preferred location was
// designated as a reception option for this shipment.", "Für diese Sendung wurde ein Liefertag als
// Empfangsoption vorgemerkt.", "The preferred day delivery on 05.12.2026 was ordered by Recipient..".
// Nor does Canada Post's "Photo available", which Ordertracker relays as a row at the delivery's second: the
// delivery photo, not a step. Nor does a provider's check of the number's length, returned as a row (`NUMBER_TYPO`).
// Nor does Spring GDS's note that it emailed the recipient, "INFORMATION. INFORMED BY EMAIL", as a provider relays it,
// nor "Suppress", a flag GlobalPost keeps to itself, as Ship24 relays it. Nor do the charges between a line and its client:
// SkyPostal's "FUEL SURCHARGE", and Alibaba.com's freight confirmed and paid, by its keys or in their words (`ALIBABA_KEYS`).
export function isNotice(description: string): boolean {
  return /enter .*?(?:postal|post|zip|phone)|select (?:a |the )?(?:carrier|destination country)|no information about your (?:package|parcel|shipment)|tracking (?:is |temporarily )?unavailable|tracking number (?:not found|is incorrect|must (?:only )?(?:contain|consist|be)\b)|check that (?:the |your )?tracking number is correct|no tracking (?:information|data)|delivery preference|captcha|verify (?:you|your)|enable javascript|try again later|by tapping the button|^(?:shipment parameters|recipient information) updated[.!]?$|^a preferred drop-off location was booked\b|^a desired (?:day for delivery|paketshop|parcel ?shop) (?:has been|was) booked\b|^keine weiteren details erforderlich[.!]?$|^(?:[a-z]+(?: [a-z]+){0,3}, )?(?:manifested but not collected email|clean email notification) sent to\b|^(?:[a-z]+(?: [a-z]+){0,3}, )?(?:delivery|collect) (?:email|sms) alert sent[.!]?$|^(?:data prevista de entrega|estimated delivery date|expected by)[.!]?$|^photo available[.!]?$|^information\. informed by (?:e-?mail|sms)[.!]?$|^suppress$|^fuel surcharge$|^(?:center_charge_confirm_success|shipping charge confirmed|pay_online|shipping paid online)$/i.test(description)
    || DHL_BOOKED_OPTION.test(description) || NUMBER_TYPO.test(description);
}

// Labels providers put where a place belongs: a feed's system user ("US, SYSTEM, SYSTEM", "SYSTEM, [US]"),
// an order system's data centre, a line-haul agent, GLS Italy's unnamed sorting hub, Poczta
// Polska's "International Postal System" for a scan relayed from abroad, China Post's "目的国"
// ("destination country"), which its feed gives an airline's arrival where it names no country's code,
// "ONLINE", which 17TRACK gives an order placed on a marketplace, as Alibaba.com's, and "Aramex Update", which
// Aramex gives a notice.
const NOT_PLACES = /^(?:(?:[A-Z]{2}, )?system(?:, system)*(?:, \[?[A-Z]{2}\]?)?|(?:uni )?data cent(?:er|re)|linehaul agent|centro di smistamento(?: - hub)?|international postal system|the carrier|目的国|online|aramex update)$/i;
// Singapore Post's status titles, which end with the country they concern ("Despatched to overseas
// (Country code: XX)", "Arrival at Destination Post (Country: XX)") and which a feed relays where the
// place belongs: they name no place, and the country is the destination's, also on the despatch abroad.
const COUNTRY_TITLE = /^\p{L}[\p{L} /'-]{2,80}\s\(country(?: code)?:\s*[A-Z]{2}\)$/iu;
// JCEX's places as 17TRACK relays them, followed by the row's UTC offset: a town in the United
// States with its state and postcode, "Example Town;CA;99999;-07:00", or the country JCEX files
// the row under, "US+08:00".
const OFFSET_PLACE = /^(?:([^;]{1,80});([A-Z]{2})?;[A-Z\d -]{0,10};|([A-Z]{2}))([+-]\d{2}:\d{2})$/;
// China Post's feed, as 17TRACK relays it, gives a US facility's town and state, then a town with
// the ZIP code, which can be another town's name: "Example Town, NC, Example Town 99999".
const US_FACILITY_PLACE = /^([^,]{1,60}), ([A-Z]{2}), [^,]{1,60} \d{5}(?:-\d{4})?$/;
// A postcode after the country, as 17TRACK also relays JCEX's places in the United States:
// "Example Town,CA,US,99999".
const POSTCODE_AFTER_COUNTRY = /^(.+,\s*([A-Z]{2}))\s*,\s*\d{4,6}(?:-\d{4})?$/;
// Poste Italiane delivers "dalla sede operativa di" the depot's town, which providers also translate.
const DEPOT_PREFIX = /^(?:dalla sede operativa di|from the operational headquarters in)\s+/i;
// Royal Mail appends a Post Office branch's postcode in brackets ("Example Post Office [ZZ9 9ZZ]"), which providers copy.
const BRACKETED_POSTCODE = /\s*\[\s*([A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})\s*\]$/i;
// China Post follows a town with its office's eight-digit code ("示例市 99999999"), which providers copy.
const OFFICE_CODE = /(?<=\p{Script=Han})\s+\d{8}$/u;
// Correios Brazil's sentence for where a step was made, "de Agência dos Correios, EXAMPLE TOWN - SP para Unidade de
// Tratamento, …", which Ship24 gives as the place: the unit it left. "INTERFACE DO SISTEMA" books a label.
const CORREIOS_UNIT = /^de ((?:Agência|Unidade) d(?:e|os) .+?|CHINA)(?: para .+)?$/;
const CORREIOS_SYSTEM = /^de INTERFACE DO SISTEMA\b.*$/;
// Chronopost's pickup point, given alone as a place with its street: "Point de retrait : EXAMPLE SHOP - 1 EXAMPLE STREET -
// 00000 - EXAMPLE TOWN - FR", of which its town and country stay.
const CHRONOPOST_POINT = /^Point de retrait : .+ - \d[\d -]{2,8}\d - ([^\d]+ - [A-Z]{2})$/;
// Correios Brazil labels a unit abroad with "País", which providers translate: "Country, CHILE".
const COUNTRY_LABEL = /^(?:country|pa[ií]s)\s*[,:-]\s*/i;
// China Post's feed, which providers relay, can give a scan's status where its place belongs,
// at times with the place after it in 【】, or the delivery's postcode before it: "Departure from【Example】",
// "Out For Delivery", "99999 DELIVERED", "ZZ9 9ZZ DELIVERED". The feed cuts long values, and an unclosed 【 holds a cut name.
const STATUS_PLACE = /^(?:arri[vy]al at|departure from|dispatching|received by carrier|in transit|out for delivery|(?:(?:export|import) )?customs clearance completed|(?:\d[\d ]*(?:-\d{4} )?(?:[A-Z]{2} )?)?delivered)(?: (?:destination )?airport| processing cent(?:er|re))?\s*(?:【(?:([^【】]*)】.*|[^【】]*))?$/i;
// The same feed's arrival given with its country's airport, "Arrival at Example Airport".
const AIRPORT_PLACE = /^(?:arri[vy]al at|departure from) (\p{L}[\p{L} .'-]{1,60}?) airport$/iu;
// The same feed's delivery at a British postcode, "ZZ9 9ZZ DELIVERED".
const POSTCODE_DELIVERED = /^([A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}) delivered$/i;
// A full Canadian or British postcode after a town, "Example Town Zz9 9zz".
const FULL_POSTCODE = /\s+([A-Z]\d[A-Z] ?\d[A-Z]\d|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})$/i;
// A post's posting office given by its postcode alone, after its country's code or not ("PL99999", "99999"),
// as providers relay UPU scans: a sender's area, which names the country at most.
const POSTCODE_ONLY = /^(?:([A-Z]{2})[- ]?)?\d{4,6}$/;
const ENGLISH_REGIONS = new Intl.DisplayNames(['en'], { type: 'region' });
// Codes Intl names that are no country: the EU, the eurozone, the UN, Outlying Oceania, the unknown region and private use.
const NOT_COUNTRIES = /^(?:EU|EZ|QO|UN|ZZ|X[A-Z])$/;

/** The country a postcode given alone as a place names by its code, '' when none, or undefined for any other place. */
function postcodeCountry(location: string): string | undefined {
  const postcode = POSTCODE_ONLY.exec(location);
  if (!postcode) return undefined;
  const code = postcode[1] && countryCode(postcode[1]) === postcode[1] && !NOT_COUNTRIES.test(postcode[1]) ? postcode[1] : undefined;
  return code ? ENGLISH_REGIONS.of(code) ?? '' : '';
}

// Countries whose places can be written in Chinese characters.
const HAN_COUNTRIES = new Set(['CN', 'HK', 'MO', 'TW', 'JP', 'KR', 'SG']);

/**
 * A place without a country a feed added: the destination's, which lines
 * append to their warehouses in China ("广州,US") and a provider spells out
 * ("Shanghai, United States"), or a country given twice ("Example State,
 * United States, United States").
 */
function withoutAddedCountry(location: string): string {
  const parts = location.split(',').map((part) => part.trim());
  const country = parts.length > 1 ? countryCode(parts.at(-1)) : null;
  if (!country) return location;
  const doubled = parts.length > 2 && countryCode(parts.at(-2)) === country;
  const key = (part: string) => part.toLowerCase().replace(/[^a-z0-9]/g, '');
  const chinese = !HAN_COUNTRIES.has(country) && parts.slice(0, -1).some((part) => /\p{Script=Han}/u.test(part)
    || CHINESE_PROVINCES.has(key(part)) || CHINESE_CITIES.has(key(part)));
  return doubled || chinese ? parts.slice(0, -1).join(', ') : location;
}

/**
 * A town a provider spells again as its region, between spaces, before its country's code
 * ("Example Example Gb"), read once. The code stays as given: the same two letters name a
 * province or state when the region is left out ("Example Town Va"), and a town whose name
 * doubles itself is given with its state's code ("Example Example Wa").
 */
function withoutSpacedRepeat(location: string): string {
  const words = location.split(' ');
  const code = words.at(-1) ?? '';
  const name = words.slice(0, -1);
  const half = name.length / 2;
  const repeated = /^\p{Lu}\p{Ll}$/u.test(code) && countryCode(code.toUpperCase()) !== null && Number.isInteger(half) && half > 0
    && name.slice(0, half).join(' ').toLowerCase() === name.slice(half).join(' ').toLowerCase();
  if (!repeated) return location;
  if (REPEATED_TOWNS.has(`${code.toUpperCase()}:${name.join(' ').toLowerCase()}`)) return location;
  return [...name.slice(0, half), code].join(' ');
}

/**
 * A place with each part given once in a row ("SH,SH,CN"), except a country
 * after a town of its name ("Mexico, Mexico").
 */
function withoutRepeatedParts(location: string): string {
  if (!location.includes(',')) return withoutSpacedRepeat(location);
  const parts = location.split(',').map((part) => part.trim());
  const repeated = (part: string, at: number) => part !== '' && part.toLowerCase() === parts[at - 1]?.toLowerCase()
    && !(at === parts.length - 1 && countryCode(part));
  return parts.some(repeated) ? parts.filter((part, at) => !repeated(part, at)).join(', ') : location;
}

/** A place without a postcode given after its country. */
function withoutPostcodeAfterCountry(location: string): string {
  const match = POSTCODE_AFTER_COUNTRY.exec(location);
  return match && countryCode(match[2]) === match[2] && !NOT_COUNTRIES.test(match[2]) ? match[1]! : location;
}

/** A US facility's town and state, without the town and ZIP code after them, or undefined for any other place. */
function usFacilityPlace(location: string): string | undefined {
  const match = US_FACILITY_PLACE.exec(location);
  return match && usStateTimeZone(match[2]) ? `${match[1]!.trim()}, ${match[2]}` : undefined;
}

/** The place a status given as a location names in 【】 or before its airport, '' when it names none, or undefined for any other location. */
function statusPlace(location: string): string | undefined {
  const postcode = POSTCODE_DELIVERED.exec(location)?.[1];
  if (postcode) return postcode.toUpperCase();
  const status = STATUS_PLACE.exec(location);
  if (!status) return AIRPORT_PLACE.exec(location)?.[1];
  const named = (status[1] ?? '').trim().replace(FULL_POSTCODE, (_, code: string) => `, ${code.toUpperCase()}`);
  return /\p{L}/u.test(named) ? named : '';
}

/**
 * A place given with its row's offset, as 17TRACK relays JCEX's: the town and state, without the
 * postcode; or the country the row is filed under, the destination, which names no place under an
 * offset that country never keeps (JCEX's rows in China at +08:00). Undefined for any other location.
 */
function offsetPlace(location: string): string | undefined {
  const match = OFFSET_PLACE.exec(location);
  if (!match) return undefined;
  const [, town, state, country, offset] = match;
  if (country) return countryKeepsOffset(country, offset!) === false ? '' : country;
  return [town!.trim(), state].filter(Boolean).join(', ');
}

/**
 * The place a provider reports for a scan, without the words before a depot's
 * town or a Correios unit, the number and kind CTT writes before a site's name, a "Country" label or a status given before the place, unless it is a
 * label or placeholder ("--") that names no place, a status title ending with
 * the country it concerns (`COUNTRY_TITLE`) or Posti's "abroad" label. A
 * postcode given alone is the country its code names, if any, and one given
 * after the country goes. A place with its
 * row's offset after it is read without it (`offsetPlace`), and a US facility's town
 * and state without the town and ZIP code after them (`usFacilityPlace`). A part given twice in a
 * row is read once (`withoutRepeatedParts`)
 * and a country a feed added goes (`withoutAddedCountry`).
 */
export function place(value: unknown): string {
  const read = withoutRepeatedParts(withoutCttSiteNumber(text(value).slice(0, 200)).replace(DEPOT_PREFIX, '').replace(BRACKETED_POSTCODE, ', $1').replace(OFFICE_CODE, '').replace(COUNTRY_LABEL, '')
    .replace(CORREIOS_UNIT, '$1').replace(CORREIOS_SYSTEM, '').replace(CHRONOPOST_POINT, '$1'));
  const location = statusPlace(read) ?? offsetPlace(read) ?? usFacilityPlace(read) ?? postcodeCountry(read)
    ?? withoutAddedCountry(withoutPostcodeAfterCountry(read));
  return /[\p{L}\p{N}]/u.test(location) && !NOT_PLACES.test(location) && !COUNTRY_TITLE.test(location) && !isPostiAbroadLabel(location)
    && !isPostnordPlacelessName(location) && !isChronopostService(location) ? location : '';
}

// A country named in capitals after a comma, ending the text: "Acceptance, RUSSIAN FEDERATION".
const FOREIGN_EVENT = /^(.*\S)\s*,\s*(\p{Lu}[\p{Lu} .'’-]{2,}\p{Lu})$/u;

/**
 * The US post's words for a scan abroad with the country after them, as a provider relays its copies of
 * an origin post's scans ("Acceptance, RUSSIAN FEDERATION", "Processed Through Facility, EXAMPLE OFFICE,
 * RUSSIAN FEDERATION"): the wording before the country and the country's code. A code ("CA") is no
 * country here: after a town it is a state.
 */
export function foreignEvent(description: string): { wording: string; country: string } | undefined {
  const match = FOREIGN_EVENT.exec(description.trim());
  const country = match ? countryCode(match[2]) : null;
  return match && country ? { wording: match[1]!, country } : undefined;
}

/** A place written in brackets after the wording, "Airline received【Hong Kong】": the wording before it and the place. */
export function trailingPlace(description: string): { wording: string; place: string } | undefined {
  const match = /^(.*\S)\s*(?:\[([^[\]]{1,60})\]|【([^【】]{1,60})】)$/u.exec(description.trim());
  const named = match ? place(match[2] ?? match[3]) : '';
  return match && named ? { wording: match[1]!, place: named } : undefined;
}

const namedWords = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * A wording that repeats its own location after a comma, as a provider's copies of USPS's scans do
 * ("Departed USPS Facility, EXAMPLE CITY, KY 12345" at "EXAMPLE CITY, KY 12345"), or after four dashes, as Ship24's
 * copies of GLS's in Poland do ("The parcel has been delivered.----Poland Sample Town"): the wording before
 * it, or the description as given.
 */
export function withoutOwnPlace(description: string, location: string): string {
  const wording = description.replace(/\s+/g, ' ').trim();
  const dashed = /^(.*?\S) ?-{4} ?([^-].*)$/.exec(wording);
  if (dashed) {
    const placed = new Set(namedWords(location));
    return namedWords(dashed[2]!).every((word) => placed.has(word)) ? dashed[1]! : description;
  }
  const tail = `, ${location.replace(/\s+/g, ' ').trim()}`;
  if (tail.length < 3 || wording.length <= tail.length || wording.slice(-tail.length).toLowerCase() !== tail.toLowerCase()) return description;
  return wording.slice(0, -tail.length).trim() || description;
}

function sourceEventStage(description: string, includeBroadMovement = true): Stage | undefined {
  // Public aggregators retain the carrier's French wording even in English.
  const french = description.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
  if (/colis en preparation chez l'expediteur/.test(french)) return 'registered';
  // Mondial Relay's hub scan, after the parcel was handed in at a relay or locker.
  if (/prise en charge de votre colis sur notre site logistique/.test(french)) return 'in_transit';
  // Chronopost's entry into a depot (its code T), as Chronopost's own map reads it, relayed with the carrier's other
  // French scans: in transit.
  if (/^entree dans l'agence[.!]?$/.test(french)) return 'in_transit';
  // Neighbour Express's first row, the shipper's data reaching its system ("shipment data generated in NB system"), as its own
  // map reads it: the shipment registered before the carrier holds the parcel.
  if (/^shipment data generated in [a-z]{2} system[.!]?$/i.test(description)) return 'registered';
  // An Post's scans keep its own whole sentences, staged as its trace codes stage them.
  const anPost = anPostWordingStage(description);
  if (anPost) return anPost;
  // Quickpac's row, spelt so, for the recipient's collection at its pickup point, days after "Ready for pickup".
  if (/^packed has been picked up[.!]?$/i.test(description)) return 'delivered';
  // A sender's parcel left at a pick-up point for a courier to collect: an acceptance, not a parcel awaiting its recipient.
  // Sameday's scan, as Postal Ninja ("has been delivered … take it to storage") and another provider ("was delivered …
  // take it to the warehouse") relay it.
  if (/^the (?:parcel|package) (?:has been|was) (?:delivered to|handed over at) the pick-?up point\. a courier will (?:pick it up|collect it)\b/i.test(description)) return 'accepted';
  // Jadlog's words for the same hand-in at one of its points, as its own map reads them.
  if (/^seu produto foi entregue em um ponto jadlog[.!]?$/i.test(description)) return 'accepted';
  // An airline's unit load device broken down at the destination airport, the parcels awaiting the forwarder there, not
  // their recipient, as a provider relays it with a non-breaking hyphen: "ULD breakdown completed, awaiting pick‑up in" a place.
  if (/^uld breakdown completed, awaiting pick[-\u2010\u2011]?up in [^,]{1,40}$/iu.test(description)) return 'in_transit';
  // myBRT's progress bar, as a provider relays it: the shipment handed to BRT, which BRT's own page calls its collection
  // (RITIRATA). "Consegnata" names the hand-over to BRT, not the delivery, and so does its English, "Shipment delivered to BRT".
  if (/^(?:spedizione consegnata a|shipment delivered to) brt[.!]?$/i.test(description)) return 'accepted';
  // CTT's code 14, the parcel waiting at its pickup point, as CTT's own map reads it, which Ship24 relays with CTT's
  // description after the title ("No ponto de entrega - Chegou ao ponto de entrega."). Other carriers' "chegou ao ponto
  // de entrega" names the station their courier leaves from.
  if (/^no ponto de entrega(?: - chegou ao ponto de entrega)?[.!]?$/.test(french)) return 'ready_for_pickup';
  // Posti's handling labels survive in aggregator histories. Registration is
  // a repeated physical scan here, and the reason can describe future customs
  // or delivery without making either the event's stage.
  if (/^(?:the )?item (?:accepted from transport(?:[.!]?$|[.!]? this is a transportation marking\b)|has arrived to destination country(?:[.!]?$|[.!]? the item has reached (?:the target country|finland)\b)|is ready for delivery in destination country[.!]?$|in process in office of exchange(?:[.!]?$|[.!]? the item is being processed\b))/i.test(description)
    || /^(?:the )?item has been registered(?:[.!]?$| the item can be registered several times during delivery\b)/i.test(description)) return 'in_transit';
  // Intelcom's round (300), as its own map reads the title, before an explanation that says the parcel
  // "will be delivered today".
  if (/^on our way to you!(?:\s|$)/i.test(description)) return 'out_for_delivery';
  // DHL's hand-over to the partner that delivers the parcel, with the link it gives cut off ("… our logistics partner CTT.
  // You can check the delivery status here:"), as DHL eCommerce Spain's own map reads it: the hand-over, not a forecast.
  if (/^your shipment will be delivered by our logistics partner [a-z][a-z .&-]{1,30}\. you can check the delivery status here:?$/i.test(description)) return 'in_transit';
  // J&T Express Germany's van loaded for the round in German, as its own map reads it, before the delivery it promises.
  if (/^die sendung ist verladen und wird ihnen in kurze zugestellt[.!]?$/.test(french)) return 'out_for_delivery';
  // A delivery still to come is no movement; only the rest of the text counts.
  const reported = deliveryForecastRemainder(description);
  if (reported !== undefined) return reported ? sourceEventStage(reported, includeBroadMovement) : undefined;
  // A last call at the pickup point says the same beside a parcel that waits: "Final Notice; Item will be returned to sender if …".
  const comingBack = englishReturnStage(description);
  if (comingBack) return trackingLanguageStage(description) === 'ready_for_pickup' ? 'ready_for_pickup' : comingBack;
  // Australia Post turning an item back between two facilities, as a provider relays it without its code: sorting scans
  // follow, so the sender does not have it yet, as its own map reads TTP-ER24.
  if (/^returned to sender - at sender request[.!]?$/i.test(description)) return 'exception';
  if (/returned to (?:the )?sender/i.test(description)) return 'returned';
  // USPS's item it cannot forward, and so sends back to the sender, as an aggregator relays it: the addressee's
  // forwarding order expired ("Forward Expired") or they moved without one ("Moved, Left no Address"). It starts the
  // return, as "Return to Sender Processed" and "Refused" do, which these rules read the same way.
  if (/\bforward expired\b|\bmoved,? left no (?:forwarding )?address\b/i.test(description)) return 'exception';
  if (/not delivered|could not.*deliver|unable to deliver|(?<!\brecall ["“]?)delivery failed/i.test(description)) return 'failed_attempt';
  // A notice card left for the recipient ends the attempt, as Canada Post reads it.
  if (/^notice (?:card )?left\b/i.test(description)) return 'failed_attempt';
  // A new attempt announced for the next round is no failure; the shared rules tell them apart.
  if (/delivery attempt/i.test(description) && [undefined, 'failed_attempt'].includes(trackingLanguageStage(description))) return 'failed_attempt';
  // Carrier-reported problems that are neither a missed attempt nor a return.
  // A new delivery date someone asked for moves on, even filed as an exception.
  // A refusal in Chinese (拒收) is one, as in English, and so is a courier's "refuse to accept".
  if (/(?<!\bdelivered with )damaged|broken in transit|lost in transit|(?:package|parcel|shipment) (?:is )?lost|refused(?: by)?|refuse to accept|拒收|rejected by (?:the )?recipient|(?:incorrect|incomplete|insufficient|unknown|invalid) address|address (?:incorrect|incomplete|insufficient|unknown|invalid)|addressee (?:unknown|cannot be located)|delivery exception|shipment exception|carrier exception|action required|awaiting instructions/i.test(description)
    && trackingLanguageStage(description) !== 'in_transit') return 'exception';
  // The shared rules tell a hold the recipient asked for, and a customs problem
  // already resolved, from a problem.
  if (/held (?:by|in|at) customs|customs (?:issue|problem)|(?:shipment|parcel) (?:held|on hold)/i.test(description)
    && [undefined, 'exception'].includes(trackingLanguageStage(description))) return 'exception';
  // A voided label was cancelled before shipping, even where a provider files
  // it as transit (17TRACK's generic code). Exact wording only, so a relabel
  // ("label voided, new label created") is not read as a cancellation.
  if (/^(?:parcel|package|shipment|(?:shipping )?label) (?:(?:has been|was|is) )?void(?:ed)?[.!]?$/i.test(description)) return 'exception';
  // Hand-overs on the way: also MailAmericas' airline delivering the bags in the destination
  // country ("Delivered by Airline") and its last-mile distributor taking the item ("Deliver to distributor"),
  // and the destination post taking the item over ("Item handed over to the local postal authority", Australia
  // Post's INT-2185 as Ship24 relays it without its code).
  if (/deliver(?:ed)? to (?:the )?(?:local carrier|delivery partner|post office|distributor)|delivered by (?:the )?airline/i.test(description)) return 'in_transit';
  // An airline handing an air waybill's freight to the forwarder at the destination airport ("Cargo Delivered. Flight
  // KE0313"), hours before the forwarder's own arrival scan there: an air leg, not the parcel's delivery.
  if (/^cargo delivered\. flight [a-z0-9]{2}\d{1,4}[a-z]?\.?$/i.test(description)) return 'in_transit';
  // Also in a line's bare form, "Hand over to local carrier", as a provider relays Rincos's.
  if (/\b(?:handed over|hand ?over) to (?:the )?local (?:postal (?:authority|operator|service)|carrier|delivery (?:agent|partner))\b/i.test(description)) return 'in_transit';
  // DHL's "Available for pickup shortly", its German "In Kürze in Filiale abholbereit" and "Ready for pickup next business
  // day" are the way to the outlet, as DHL's own map reads them. So is "Forwarding to outlet", its English of
  // "Weiterleitung an Filiale" as Ship24 relays it.
  if (/^forwarding to (?:the )?(?:retail )?outlet[.!]?$/i.test(description)) return 'in_transit';
  if (/will be available for (?:pickup|collection)|\bavailable for (?:pick ?up|collection) (?:shortly|soon)\b|\bin k(?:ü|ue|u)rze\b[^.]*\babholbereit\b|\bready for (?:pick ?up|collection) (?:on )?(?:the )?next (?:business|working) day\b/i.test(description)) return 'in_transit';
  // InPost's steps as aggregators relay them, as its own map reads them: a logistics centre taking the parcel in on
  // the way, after the courier's collection and again on each round trip, and its hand-over to the courier for delivery.
  if (/^accepted at the logistics cent(?:er|re)[.!]?$/i.test(description)) return 'in_transit';
  if (/^handed over for delivery[.!]?$/i.test(description)) return 'out_for_delivery';
  // DHL Parcel's courier given the parcel for the round, as Ship24 relays it, before the courier's attempt.
  if (/^shipment handed out to courier for delivery[.!]?$/i.test(description)) return 'out_for_delivery';
  // InPost's lines on a UK parcel, the parcel on its way to InPost and then in InPost's hands, which 17TRACK files under
  // its generic transit code: the shared rules' reading outranks the code.
  if (/^(?:your parcel is on its way to inpost\. please check back for updates|we have your parcel(?:\. please check back for updates)?)[.!]?$/i.test(description)) {
    const inpost = trackingLanguageStage(description);
    if (inpost) return inpost;
  }
  // Deppon's handing to the courier who delivers it today, with the courier's contact, which 17TRACK files under its
  // generic transit code: out for delivery, as Deppon's own map reads its delivery scan (SENT_SCAN).
  if (/^快件交[给給][^，,。]{1,60}[，,] ?今日将?[为為]您派送(?:[，,。]|$)/.test(description)) return 'out_for_delivery';
  // J&T Express China's courier collecting the parcel for an outlet ("【…网点】的<courier>已取件,物流问题请联系：…"), which
  // 17TRACK files under its generic transit code: the acceptance, as J&T China's own status 已揽件 reads it.
  if (/^【[^【】]{1,40}(?:网点|網點)】的[^，,。；;【】]{0,20}已取件(?:[，,。；;]|$)/.test(description)) return 'accepted';
  // A Chinese parcel kept at a station, locker or pickup point for the recipient ("快件已由…快递员…送达菜鸟驿站暂存，取件地址：
  // …"), which aggregators file under their delivery round's or delivery's code: waiting for collection, as the shared
  // rules read it for the Chinese carriers' own trackers.
  if (/\p{Script=Han}/u.test(description) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(description)
    && trackingLanguageStage(description) === 'ready_for_pickup') return 'ready_for_pickup';
  // DHL eCommerce Poland's sending terminal taking the parcel in, in 17TRACK's words, filed under its generic transit
  // code. DHL's own history reads reaching that terminal as the acceptance.
  if (/^shipment accepted at (?:the )?dhl shipping terminal[.!]?$/i.test(description)) return 'accepted';
  // Česká pošta's English, as aggregators relay it and its own map reads it: the sender's data, the posting, the
  // way to the delivery office, an item left for collection at a post office or Balíkovna, at home or at the destination
  // post's delivering office, and one sent back unclaimed.
  // An item from abroad is first "sent to the destination country", the day the sending post dispatches it.
  if (/^receipt of data about consignment[.!]?$/i.test(description)) return 'registered';
  if (/^the consignment was sent for transportation[.!]?$/i.test(description)) return 'accepted';
  // The office of exchange taking in an item on its way abroad or from abroad, after its posting, and the destination
  // country's holding it, as an inward office holds an item for customs: in transit.
  if (/^the consignment was accepted by (?:the )?post office of exchange(?: in the country of destination)?[.!]?$/i.test(description)
    || /^the consignment has been detained at the post office of exchange at the destination country[.!]?$/i.test(description)) return 'in_transit';
  // Its preparation for a delivery, or for another after a missed one, is still on the way.
  if (/^the consignment (?:left the logistics hub|is being prepared for (?:re)?delivery(?: in the destination country)?|was sent to the destination country)[.!]?$/i.test(description)) return 'in_transit';
  if (/^the consignment was deposited(?: - addressee not at home| to balíkovna| at the delivering post office in the destination country)[.!]?$/iu
    .test(description)) return 'ready_for_pickup';
  if (/^the consignment was sent back(?: to the sender)? - the consignment was not picked up by the addressee\b/i.test(description)) return 'exception';
  // DobroPost's record of a parcel its customer announced, as 17TRACK relays it without a code: it comes before
  // DobroPost's warehouse in China assembles the goods ("На комплектации"), so nobody has the parcel yet.
  if (/^виртуальная посылка[.!]?$/iu.test(description)) return 'registered';
  // MailAmericas' scans as a provider relays them, its group before its wording, read as MailAmericas' map reads
  // their codes: the label (OC-1), the origin warehouse's receipt (WH-1), the intermediate warehouse in the destination
  // country (WI) and the delivery office's receipt (LM-1).
  if (/^order created\. label generated[.!]?$/i.test(description)) return 'registered';
  if (/^origin warehouse\. received at origin warehouse[.!]?$/i.test(description)) return 'accepted';
  if (/^wi\s*[–-]\s*intermediate warehouse\. (?:container (?:received|reception)|package (?:received at|reception at) intermediate warehouse|processed)[.!]?$/i
    .test(description)) return 'in_transit';
  if (/^delivery office\. received at branch[.!]?$/i.test(description)) return 'in_transit';
  // Bring's pre-advice (PRE_NOTIFIED) and its terminal's registration of the parcel (IN_TRANSIT), in Bring's English
  // as a provider relays them, read as Bring's map reads their codes.
  if (/^the sender has let us know that a parcel is on its way[.!]?$/i.test(description)) return 'registered';
  if (/^the parcel has been registered with us[.!]?$/i.test(description)) return 'in_transit';
  // A cross-border line's receipt of the parcel for processing, and its record of the international carrier's data at
  // the same minute, before it processes the parcel and sends it on.
  if (/^package received for processing[.!]?$/i.test(description)) return 'accepted';
  if (/^shipment info received by (?:the )?international carrier[.!]?$/i.test(description)) return 'registered';
  // Cainiao's pickup (PU_PICKUP_SUCCESS) and its consolidation warehouse taking the parcel in (CW_INBOUND) and handling
  // it (CW_COMMON_PROCESSING1), after the pickup and the sorting centres, as AliExpress's, iMile's and its other partners'
  // maps read them.
  if (/^received by logistics company[.!]?$/i.test(description)) return 'accepted';
  if (/^(?:received by|processing at) warehouse[.!]?$/i.test(description)) return 'in_transit';
  // International Bridge's receipt at its facility, which USPS copies as "Arrived Shipping Partner Facility".
  if (/^package received by ib[.!]?$/i.test(description)) return 'in_transit';
  // Sender pre-advice such as Quickpac's "Shipment recorded by sender (data delivered)".
  if (/being prepared by the sender|recorded by (?:the )?(?:foreign )?sender|\bdata delivered\b|en route to .*awaiting processing/i.test(description)) return 'registered';
  // 17FEIA's customs broker taking the parcel to its warehouse after the flight, as Ship24 relays it with
  // 17FEIA's label or "OTHER" and as 17FEIA's map reads it.
  if (/^broker picked up shipment and delivered to warehouse\.(?:,\s*\S+)?$/i.test(description)) return 'customs';
  // iMile's parcel left at a pickup point for the recipient's code, the point in 【】, emptied or left out with its brackets
  // as a provider relays it, as iMile's map reads it: "The parcel has been delivered to 【…】. Please collect your parcel
  // promptly at 【…】 using your pickup code.".
  if (/^the parcel has been delivered to(?:\s*【[^】]*】|\b[^【】]*\. please collect your parcel\b)/iu.test(description)) {
    const point = imileSentenceStage('', description);
    if (point) return point;
  }
  // The bare word also appears in handoffs, forecasts and negations ("delivered
  // to airline", "expected to be delivered", "not yet delivered"); those follow
  // the language rules instead of reading as a delivery.
  if (/\bdelivered\b|delivery completed/i.test(description)
    && [undefined, 'delivered'].includes(trackingLanguageStage(description))) return 'delivered';
  // An order ready for the courier to collect from its sender is a registration, and a parcel
  // ready for the customs agent is at customs, as the shared rules read them, whatever transit
  // code a provider files them under.
  if (/(?<!\bnot (?:yet )?)ready for (?:pickup|collection)|available for (?:redelivery or )?(?:pickup|collection)/i.test(description)) {
    const read = trackingLanguageStage(description);
    return read === 'registered' || read === 'customs' ? read : 'ready_for_pickup';
  }
  // Correos Express's way to the destination town, as Ship24 words it: "now out for delivery to
  // the destination facilities on one of our vehicles". Its own map reads it as transit.
  if (/^en route to the destination location\b/i.test(description)) return 'in_transit';
  // Track123 puts the round's heading before each of a postal item's last scans: "OUT FOR DELIVERY - ATTEMPTED DELIVERY" is the attempt.
  const underRound = /^out for delivery - (attempted delivery|arrived at delivery office)$/i.exec(description)?.[1]?.toLowerCase();
  if (underRound) return underRound === 'attempted delivery' ? 'failed_attempt' : 'in_transit';
  // "The status will be updated once shipment is out for delivery" is not the round itself, nor are Evri's "we'll let
  // you know when it's out for delivery" and Apple Express's "Parcel Received, Out for Delivery Soon".
  if (/out for delivery/i.test(description)
    && !/(?:once|when|as soon as) (?:(?:the |your )?(?:shipment|parcel|package|item) is|it(?:['’]s| is)) out for delivery|\bout for delivery (?:soon|to (?:the |a )?(?:courier|carrier)$)/i.test(description)) return 'out_for_delivery';
  // PostNL's customs stamps, as providers relay them, read as the carriers that carry PostNL's feed read them (Spring
  // GDS, SpeedPAK, Correos): the pre-declaration is the item's data filed with customs before PostNL has it, and the
  // duties confirmed come with its clearance.
  if (/^pre-declaration of the item has been received by customs[.!]?$/i.test(description)) return 'registered';
  if (/^duties and taxes confirmed by customs[.!]?$/i.test(description)) return 'in_transit';
  // A provider's "Custom Receive" on a China Post parcel, minutes after its "presented to import customs": the
  // destination's customs taking the item in.
  if (/^custom receive[.!]?$/i.test(description)) return 'customs';
  // Asendia's customs data sent ahead (CUSTDATASENT), as a provider relays it whole after the departure from origin:
  // electronic data filed before customs has the parcel, as Asendia's own map reads the code, not a clearance.
  if (/^customs data sent[.!]?$/i.test(description)) return 'in_transit';
  // SkyPostal's PCN, the destination's customs declaration lodged from its Miami hub before the flight, as a provider
  // relays it whole and SkyPostal's own map reads the code: customs takes the parcel up only after the landing.
  if (/^pre customs entry\.?$/i.test(description)) return 'in_transit';
  // A Hong Kong forwarder's export release with its slash spaced and the city after it, as a provider relays a Shenshijie
  // parcel's "Export customs / released Hong Kong": the release, as the shared rules read "Export customs/release [City]".
  if (/^(?:import|export) customs \/ released?(?: [a-z][a-z .'-]{1,40})?$/i.test(description)) return 'in_transit';
  // Israel Post's sort to the delivery point once customs released the parcel, as a provider relays it ("Sorted to delivery
  // point (after Customs)"): the parcel moves on, as Israel Post's own map reads its release towards the delivery point.
  if (/^sorted to delivery point \(after customs\)[.!]?$/i.test(description)) return 'in_transit';
  // Customs wording outranks a provider's own stage. The shared rules tell a
  // release or a completed clearance, and a refusal, from customs still at work.
  if (/customs|clearance/i.test(description)) {
    const read = trackingLanguageStage(description);
    return read === 'in_transit' || (read === 'exception' && CUSTOMS_REFUSAL.test(description)) ? read : 'customs';
  }
  if (/instruction data.*provided.*electronically|instruction data transmitted\b|electronic information|information (?:received|submitted)|label (?:created|printed)|pre.?advice|shipment announced/i.test(description)) return 'registered';
  // The same in Chinese, a forwarder platform's row for the order's data received before the parcel ("货物电子信息已经收到"),
  // as 4PX's, PWB's and JRT's maps read it.
  if (/^货物电子信息已经收到[.。]?$/u.test(description)) return 'registered';
  if (/will be transported to the destination country/i.test(description)) return 'in_transit';
  // A provider's whole rows for parcels under no carrier map. The shipment's data, before the parcel enters the network.
  if (/^pending entry into network\.?$/i.test(description)) return 'registered';
  // CTT Express's incidents, read as its own map reads them: a round that did not reach the recipient, and a delivery put
  // off by a local holiday.
  if (/^incidence\. recipient does not respond\.?$/i.test(description)) return 'failed_attempt';
  if (/^incidence\. local holiday\.?$/i.test(description)) return 'exception';
  // LX Pantos's export warehouse in and out and its flight, and a line's waits at origin for its export declaration and flight: on the way, no hold.
  if (/^(?:origin distribution center (?:in|out)|origin onboard|package waiting for export declaration|the package is waiting for the flight to load)\.?$/i
    .test(description)) return 'in_transit';
  // An airline's receipt of the freight and its arrival notice to the forwarder, naming the flight: an air leg, no acceptance or pickup.
  if (/^(?:freight on hand|consignee notified\. flight [a-z0-9]{2}\d{1,4}[a-z]?)\.?$/i.test(description)) return 'in_transit';
  // The same receipt in an airline's status line with its code, flight and pieces, from the shipper (RCS) or as freight on
  // hand (FOH): "Received from shipper (RCS). Flight: XX0000. Pieces: 1".
  if (/^(?:received from shipper \(rcs\)|cargo received \(foh\))\. flight: [a-z0-9]{2}\d{1,4}[a-z]?\. pieces: \d{1,4}\.?$/i
    .test(description)) return 'in_transit';
  // An airline's booking of the air waybill on a flight, with its pieces, weight and schedule: "Shipment Booked. 1 Pieces/2 kg.
  // Flight XX0000 AAA → BBB. ETD 01-Jan-2030 01:00:00. ETA …". The shipment's data before the airline has the freight, as the
  // airlines' own maps read their BKD; a booking of a later leg after the freight moved reads as transit, like any late registration.
  if (/^shipment booked\. \d{1,4} pieces?\/\d{1,6}(?:[.,]\d{1,3})? ?kgs?\. flight [a-z0-9]{2}\d{1,4}[a-z]? [a-z]{3} (?:→|->) [a-z]{3}\. etd \d{1,2}-[a-z]{3}-\d{4} \d{1,2}:\d{2}(?::\d{2})?\. eta \d{1,2}-[a-z]{3}-\d{4} \d{1,2}:\d{2}(?::\d{2})?\.?$/i
    .test(description)) return 'registered';
  // The same booking in that status line: "Shipment booked (BKD). Flight: XX0000. Pieces: 1".
  if (/^shipment booked \(bkd\)\. flight: [a-z0-9]{2}\d{1,4}[a-z]?\. pieces: \d{1,4}\.?$/i.test(description)) return 'registered';
  // The same steps in another airline's status line, with the pieces and the weight: the booking ("Booking confirmed, Qty: 1,
  // Weight: 2") before the airline has the freight, then its receipt from the shipper and the freight manifested on a flight
  // ("Manifested, Qty: 1"), an air leg, and the consignee notified of the freight's arrival ("Notified, qty: 1, weight: 2"),
  // as the arrival notice naming the flight reads.
  if (/^booking confirmed, qty: \d{1,4}(?:, weight: \d{1,6}(?:[.,]\d{1,3})?)?\.?$/i.test(description)) return 'registered';
  if (/^(?:received from shipper|manifested|notified), qty: \d{1,4}(?:, weight: \d{1,6}(?:[.,]\d{1,3})?)?\.?$/i.test(description)) return 'in_transit';
  // A site's scan (FedEx International Connect's 217), a hub's storage (Pactic's 15) and a last mile's registration of the parcel: on the way.
  if (/^(?:site scan|(?:hub storage|stored at the hub)|registered by last mile carrier)\.?$/i.test(description)) return 'in_transit';
  // A parcel shop or locker holding the parcel for the recipient, as Pactic's 30 and WanbExpress's partner read it.
  if (/^placed in parcelshop\/parcel locker\.?$/i.test(description)) return 'ready_for_pickup';
  // An Post's sender handing the parcel in at a drop-off point, as a provider relays it: the acceptance.
  if (/^received at drop-off point\.?$/i.test(description)) return 'accepted';
  // A courier sent to collect the parcel from the sender, as Ship24 relays it: the parcel is not with the carrier yet.
  if (/^a car was sent for pickup\.?$/i.test(description)) return 'registered';
  // A hub's receipt of the parcel, relayed whole: on the way.
  if (/^received at hub\.?$/i.test(description)) return 'in_transit';
  // SkyPostal's transfer hub taking the parcel in (PRH), as a provider relays it whole: on the way, as SkyPostal's own map
  // reads the code.
  if (/^package received at (?:the )?transfer hub\.?$/i.test(description)) return 'in_transit';
  // USPS's notice that local weather delays the delivery, relayed whole: the parcel is still on its way.
  if (/^delivery delay, local weather issue\.?$/i.test(description)) return 'in_transit';
  // Asendia's manifest for a La Poste parcel, as a provider relays it whole: the shipment's data, before any scan.
  if (/^manifest to asendia created\.?$/i.test(description)) return 'registered';
  // DPD Germany's hub scan, as a provider relays it whole: on the way.
  if (/^hub passage\.?$/i.test(description)) return 'in_transit';
  // SkyPostal's Miami hub steps, as a provider relays them whole and SkyPostal's own map reads their codes: the buyer's
  // tax ID collected (TIC) and the shipment's papers (DCO), both at the second of its data, before the hub has the
  // parcel; the bag holding it reaching the hub (RUT); the hub's X-ray (XRS) and the parcel bagged for export (INC).
  if (/^(?:tax id collected|documentation complete)\.?$/i.test(description)) return 'registered';
  if (/^receptacle received in us transport facility\.?$/i.test(description)) return 'accepted';
  if (/^(?:x-ray scan|nested to receptacle)\.?$/i.test(description)) return 'in_transit';
  // A South African courier's depot steps, as a provider relays them on BUFFALO's parcels: the parcel in a container
  // between hubs, on the depot's floor, as Laser Logistics's map reads "On Floor", and taken off a delivery trip back
  // onto the floor before its next trip.
  if (/^(?:in container|on floor|force to floor from trip)\.?$/i.test(description)) return 'in_transit';
  // A bare outbound scan, a facility sending the parcel on, as Dachser's map reads its own.
  if (/^outbound\.?$/i.test(description)) return 'in_transit';
  // USPS's delivery to an agent who delivers the item on, as a provider relays it with the town and state after it,
  // at the minute of USPS's own delivered scan: USPS's part is done.
  if (/^tendered to agent for final delivery(?:, [^,]{1,60}){0,2}\.?$/i.test(description)) return 'delivered';
  // A UPU relay's first row, the item at its sending customer's warehouse in the origin country, days before it leaves
  // that country: the post knows of the item, which has not moved yet.
  if (/^customer['’]s warehouse in (?:the )?\p{L}[\p{L} ,.'()-]{1,80}$/iu.test(description)) return 'registered';
  // Veho's own events in Ship24's words, as Veho's own map reads them: the driver leaving its facility with the parcel for the
  // round (`pickedUpFromVeho`, "Out for delivery" on Veho's tracker), not a collection from the sender; the parcel back there from
  // a round that did not deliver it (`returnedToVeho`), out again on the next one; and one left at a wrong address (`misdelivered`).
  if (/^picked up from veho[.!]?$/i.test(description)) return 'out_for_delivery';
  if (/^returned to veho[.!]?$/i.test(description)) return 'failed_attempt';
  if (/^misdelivered[.!]?$/i.test(description)) return 'exception';
  if (!includeBroadMovement) return undefined;
  const providerStage = providerWordingStage(description);
  if (providerStage) return providerStage;
  // A recipient collecting the parcel, a hand-over to an airline and one to the recipient's side are no acceptance.
  if (/package received at dhl ecommerce|^pick-up was successful[.!]?$|accepted|(?<!\byou(?: have|'ve|’ve)? )collected|picked up|handed over(?! to (?:the |an |a |your )?(?:airline|air carrier|recipient|addressee|consignee|customer|receiver|neighbou?r|you)\b)/i.test(description)) return 'accepted';
  if (/transit|arrived|departed|processed|processing completed at origin|sorting|sorted|transport|dispatched|en route|loaded to movement/i.test(description)) return 'in_transit';
  return undefined;
}

/**
 * Whole scans the aggregators relay in their own or a carrier's words, which
 * no shared rule reads: warehouse and terminal steps, order notices and
 * Chinese postal scans. Each is matched whole, so it says nothing about
 * other wording.
 */
function providerWordingStage(description: string): Stage | undefined {
  // Ship24 relays some feeds' scans with the feed's category or original wording
  // after the sentence: "Order confirmed., OTHER", "Warehouse receipt., 仓库收货".
  const value = description.trim().normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .replace(/\.,\s*(?:other|\p{Script=Han}[\p{Script=Han}\s]*)$/iu, '.');
  const relayed = relayedWordingStage(value);
  if (relayed) return relayed;
  // BRT's English status for a parcel on its delivery round reads "FOR DELIVERY" alone.
  if (/^for delivery[.!]?$|^delivery in progress, (?:first|second|third|\d+(?:st|nd|rd|th)) attempt\b|scanned for delivery[;,] ?the courier is\b|^delivery branch\. in the hands of the mailman[.!]?$|^przesyłka wydana do doreczenia kurierowi \w{2,20}[.!]?$|派送员派送途中/i.test(value)) return 'out_for_delivery';
  // A warehouse order's creation, "Created" alone, as Ship24 relays it before the order's packing and invoice.
  if (/^created[.!]?$|^order confirmed[.!]?$|^order received(?: successfully)?[.!]?$|^creat(?:e|ed)\. (?:parcel|shipment(?: order)?) created\b|^pre-shipment info sent to\b|^the order has information pending customer confirmation[.!]?$|^waiting for (?:the )?carrier to collect the order[.!]?$|^registered in the system[.!]?$|^your order has been received[.!]?$|^tracking number assigned[.!]?$|^shipment order approved\/confirmed[.!]?$/i.test(value)) return 'registered';
  // Intelcom's first status and its pickup at the merchant, codes 0 and 105 as its own map reads them, with
  // the explanation providers relay after them.
  if (/^your package will be in good hands with (?:intelcom|dragonfly)!(?:\s|$)/i.test(value)) return 'registered';
  // Estafeta's notice for a guide it has generated before the parcel reaches it, as Estafeta's own answer reads it and as
  // a provider relays it: the label alone.
  if (/^la guia ha sido generada sin embargo el envio aun no es depositado en estafeta[.!]?$/i.test(value)) return 'registered';
  if (/^(?:intelcom|dragonfly) has your package!(?:\s|$)/i.test(value)) return 'accepted';
  // Its station preparing the delivery (108 and 155) and the delivery (601), each with the explanation after
  // it, as its own map reads the titles. The round (300) is read before delivery forecasts.
  if (/^your package is being prepared for delivery!(?:\s|$)/i.test(value)) return 'in_transit';
  if (/^hooray! your package is here[.!]?(?:\s|$)/i.test(value)) return 'delivered';
  // Spring GDS recording the parcel's data, as Postal Ninja relays it after the parcel was created there.
  if (/^information\. parcel recorded successfully[.!]?$/i.test(value)) return 'registered';
  // An import declaration lodged under an INFORMATION heading, between the parcel's customs declaration and its
  // release, as a provider relays it: the parcel is in customs.
  if (/^information\. import declaration sent[.!]?$/i.test(value)) return 'customs';
  // PostNL's check of a parcel it takes in, with the surcharge it asked for settled, as Postal Ninja relays it at the
  // minute of PostNL's receipt: its own map reads the wording so.
  if (/^shipment checked\. additional payment completed[.!]?$/i.test(value)) return 'accepted';
  // Cainiao's warehouse packing the order, between the order it received and the parcel leaving it, in
  // Postal Ninja's and Ship24's words, and the parcel leaving it, as Cainiao's own map reads
  // GWMS_PACKAGE and GWMS_OUTBOUND.
  if (/^package finished[.!]?$|^package (?:is )?ready for shipping from (?:the )?warehouse[.!]?$/i.test(value)) return 'registered';
  if (/^package shipped out from (?:the )?warehouse[.!]?$/i.test(value)) return 'in_transit';
  // KTD's steps as a provider relays them: the first carrier's local warehouse taking the parcel in and
  // sending it on to KTD's warehouse, the parcel leaving that, its export declared and its flight taking off.
  if (/^package received and scanned at the carrier['’]s local warehouse[.!]?$/i.test(value)) return 'accepted';
  if (/^package leaves the carrier['’]s local warehouse[.!]?$|^your item has left the [a-z ]{1,40} warehouse[.!]?$|^export declaration (?:in progress|completed)[.!]?$|^take ?off[.!]?$/i.test(value)) return 'in_transit';
  // A buying agent's warehouse in China, as the providers relay its steps: the goods signed for and booked in, the
  // parcel packed and confirmed while the buyer pays for its shipping, then released with its international number
  // and flown. The warehouse has the parcel from its first step, as a "Warehouse receipt" reads.
  if (/^package signed by warehouse[.!]?$|^warehouse inbound complete[.!]?$|^package has been [a-z]{3,14} and confirmed, waiting (?:for )?payment[.!]?$|^payment success(?:ful)?, pending outbound release[.!]?$/i.test(value)) return 'accepted';
  if (/^package has been released from warehouse, international tracking number: [a-z0-9-]{6,40},?$|^cargo is on scheduled flight[.!]?$/i.test(value)) return 'in_transit';
  // The same release in Chinese, as a provider relays it on an Alibaba.com Logistics parcel: "包裹已出库，国际快递单号 …".
  if (/^包裹已出库[，,]\s*国际快递单号[:：]?\s*[a-z0-9-]{6,40}[。.]?$/iu.test(value)) return 'in_transit';
  // MRW's own wording for a parcel left at one of its pickup points, relayed by a provider,
  // and for its pickup from the sender still to come, as MRW's own map reads them.
  if (/^depositado en punto mrw[.!]?$/i.test(value)) return 'ready_for_pickup';
  if (/^pendiente de recoger[.!]?$/i.test(value)) return 'registered';
  // DPD Portugal's own wording, relayed by a provider without its code, as DPD Portugal's map reads
  // it: the sender's drop-off at a pickup point, the courier's collection, and a depot's intake.
  if (/^depositado pelo cliente\/expedidor[.!]?$|^encomenda recolhida[.!]?$/i.test(value)) return 'accepted';
  if (/^entrada em armaz[ée]m[.!]?$/i.test(value)) return 'in_transit';
  // ELTA taking in a parcel posted with it, as Ship24 relays it at the minute of ELTA's own "Item deposited at ELTA":
  // the post's pickup of the shipment, not a parcel waiting for its recipient.
  if (/^pick up shipment[.!]?$/i.test(value)) return 'accepted';
  // FedEx's station holding the parcel for a later delivery day that was asked for, as a provider relays it after the
  // station's arrival scan: the parcel waits for that day, and no round has failed.
  if (/^future delivery requested[.!]?$/i.test(value)) return 'in_transit';
  // Sameday's network before it has the parcel, as a provider relays it: a courier will collect the parcel from the
  // sender soon, in Bulgarian or English, as Sameday's own map reads its English, and the sender did not hand it
  // over, which stops the parcel.
  if (/^скоро ще вземем пратката ви от подателя[.!]?$|^we will pick up the package soon from the sender[.!]?$/iu.test(value)) return 'registered';
  if (/^подателят не предаде пратката[.!]?$/iu.test(value)) return 'exception';
  // Russian Post's hand-over, as a provider relays it and Postal Ninja translates it: to the addressee, by any
  // means, delivers the parcel, and to the sender ends its return.
  if (/^вручение адресату(?: [\p{L} ]+)?[.!]?$|^вручено \d{1,2} \p{L}+[.!]?$|^handed over\. delivery to the addressee(?: [a-z ]+)?[.!]?$/iu.test(value)) return 'delivered';
  if (/^вручение отправителю(?: [\p{L} ]+)?[.!]?$|^handed over\. delivery to the sender(?: [a-z ]+)?[.!]?$/iu.test(value)) return 'returned';
  // Russian Post's steps on mail from abroad, as 17TRACK relays them: the shop's customs data, sent
  // before the parcel is posted, in a provider's English copy "Prepared for shipping"; the acceptance; and the office
  // of exchange. The shared language rules read the customs rows. The wording has lost its diacritics: "приём"
  // reads "прием".
  if (/^prepared for shipping[.!]?$/iu.test(value)) return 'registered';
  if (/^прием[.!]?$|^acceptance[.!]?$/iu.test(value)) return 'accepted';
  if (/^(?:обработка[,.:–—-]\s*)?(?:прибыло в|покинуло) место международного обмена[.!]?$/iu.test(value)) return 'in_transit';
  // Israel Post's lines on mail from abroad, as a provider translates its Hebrew, an office or nothing before the comma:
  // the sending post's notice of the item, its acceptance, and its dispatch from the office of exchange.
  if (/^received information about a package intended to be sent[.!]?$/i.test(value)) return 'registered';
  if (/^(?:(?:[^,]{0,60})?,\s*-\s*)?the item has been received for shipping[.!]?$/i.test(value)) return 'accepted';
  if (/^(?:[^,]{0,60})?,\s*-\s*the item has been shipped[.!]?$/i.test(value)) return 'in_transit';
  // A Chinese consolidator's steps, as a provider relays its codes, results show them (`ALIBABA_KEYS`) or its English says them: the first mile waiting for its
  // collection, collected, and signed for at the consolidator's centre; the centre weighing the parcel and sending it
  // out to the line, which takes it in and moves it on its main line.
  if (/^(?:head_wait_pickup|waiting for pickup from the supplier)$/i.test(value)) return 'registered';
  if (/^head_pickup$/i.test(value)) return 'accepted';
  if (/^(?:head_sign|center_dispatch|center dispatch|center check weight|operation center weighing|center_outbound_success|sent out from the center|line_receive_success|received by the shipping line|line delivery main line success)$/i.test(value)) return 'in_transit';
  // A line's customs clearance begun and its flight landed, in its Chinese, as a provider relays them beside its English.
  if (/^清关开始$/u.test(value)) return 'customs';
  if (/^航班到达$/u.test(value)) return 'in_transit';
  // A shipment's data recorded before any carrier has it: a manifest, Correios' label issued, and a German
  // forwarder's receipt of the shipping information.
  if (/^manifested or recorded[.!]?$|^etiqueta emitida[.!]?$|^der spediteur hat die versandinformationen erhalten[.!]?$/i.test(value)) return 'registered';
  // Deutsche Post's note that the sender announced the item's posting on a day, as a provider relays it the day before
  // the posting: the sender's data, before the post has the item. So is a label made on a cross-border platform for the
  // carrier: "Carrier label generated via …".
  if (/^der absender hat die einlieferung dieser sendung am \d{1,2}\.\d{1,2}\.\d{2,4} bei der deutschen post angekundigt[.!]?$/i.test(value)
    || /^carrier label generated(?: via [a-z0-9][a-z0-9 .&'-]{0,40})?[.!]?$/i.test(value)) return 'registered';
  // Paquetexpress's pickup rows, as a provider relays them without their codes, read as its own map reads the codes: the
  // pickup planned (HCP), the driver's collection with the sender after "A" (HCM), and the parcel in the branch's warehouse (HCA).
  if (/^recoleccion planeada[.!]?$/i.test(value)) return 'registered';
  if (/^recoleccion realizada(?: a \S.{0,80})?[.!]?$|^confirmacion de recoleccion en almacen[.!]?$/i.test(value)) return 'accepted';
  // Its branches receiving the parcel on the way (WHU), a transshipment branch or the destination one, in transit as its
  // own map reads them when the delivery type is not a pickup at that branch, which the relay does not say.
  if (/^recibida en sucursal(?: destino| de transbordo)?[.!]?$/i.test(value)) return 'in_transit';
  // A Hong Kong forwarder's script, as a provider relays a Shenshijie parcel's with the city after the wording: its
  // processing centre receiving the shipment, the first scan in its hands, and the airline taking the parcel after the
  // hand-over to the carrier that flies it, before the departure.
  if (/^the hong ?kong processing cent(?:er|re) has received the shipment(?: hong ?kong)?[.!]?$/i.test(value)) return 'accepted';
  if (/^the airline accepts(?: [a-z][a-z .'-]{1,40})?[.!]?$/i.test(value)) return 'in_transit';
  // DHL eCommerce's first mile through USPS, as a provider relays it: USPS taking the parcel from the sender, its legs on
  // the way to DHL eCommerce's facility and the security screening there before the export. The facility's return of
  // a parcel to the customer that shipped it starts the trip back: the parcel's later scans carried it to the town its
  // first mile began in.
  if (/^received by usps[.!]?$/i.test(value)) return 'accepted';
  if (/^enroute[.!]?$|^package screened successfully[.!]?$/i.test(value)) return 'in_transit';
  if (/^returned to customer(?: \[[a-z ]{1,40}\])?[.!]?$/i.test(value)) return 'returned';
  // A hand-over to the courier that delivers, as Canpar's own map reads it (INA).
  if (/^handed off to a local delivery partner[.!]?$/i.test(value)) return 'in_transit';
  // A Spanish network's notice that the shipment has yet to reach the destination depot, with news to follow.
  if (/^el envio esta pendiente de llegar a destino\. en cuanto se reciba, actualizaremos la situacion[.!]?$/i.test(value)) return 'in_transit';
  // A parcel the sender is still preparing, as 17TRACK relays Packeta's first row; USPS awaiting an item another
  // carrier brings it, as a provider relays it between that carrier's scans.
  if (/^parcel is being prepared[.!]?$|^pre-shipment, usps awaiting item[.!]?$/i.test(value)) return 'registered';
  // The sender's drop at a parcel locker, as Postal Ninja relays Royal Mail's.
  if (/^sender dropped off an item at (?:a |the )?parcel locker[.!]?$/i.test(value)) return 'accepted';
  // Colissimo's import formalities under way, in the English a provider relays beside its customs clearance.
  if (/^the import formalities are in progress for your shipment[.!]?$/i.test(value)) return 'customs';
  // A Chinese line's note, days after its hand-over to the local carrier, that it found a missing item and is pressing
  // that carrier to process it: the parcel is on its way again.
  if (/^missing item found\s*[—–-]{1,2}\s*urging the carrier to process the goods[.!]?$/i.test(value)) return 'in_transit';
  // The origin country a parcel left, as 17TRACK words the export.
  if (/^shipped from \p{L}[\p{L} .'-]{1,39}[.!]?$/iu.test(value)) return 'in_transit';
  // A country the shipment left, as a provider relays DHL's "Shipment left Poland". Only a country's name of three
  // letters or more, since a code reads "at" or "in": a shipment left at a door or with a neighbour is a delivery.
  const left = /^(?:the )?shipment (?:has )?left (\p{L}[\p{L} .'-]{2,39}?)[.!]?$/iu.exec(value);
  if (left && countryCode(left[1]) !== null) return 'in_transit';
  // A delivery the addressee missed, in the words a provider relays for a Romanian round: Poșta Română's notice
  // ("Avizat", notified) and the UPU's English for an attempt the addressee was told of, beside the sending post's
  // "Addressee not present - Message left".
  if (/^avizat[.!]?$|^shipment presented without success\. addressee is informed[.!]?$/i.test(value)) return 'failed_attempt';
  // A Spanish network's round that missed the recipient, in the English a provider relays for a Spring GDS parcel in the
  // minute of Spring GDS's own "consignee was absent".
  if (/^consignee away[.!]?$/i.test(value)) return 'failed_attempt';
  // Zeleris's sentences, such as its round that missed the recipient ("No hemos podido entregarte el envío"), read as its
  // own map reads them, for a provider that does not name Zeleris and for the scans filed under no carrier.
  const zeleris = zelerisScanStage(value);
  if (zeleris) return zeleris;
  // The destination post's delivery office processing the item before its round, in Japan Post's English as Track123
  // relays it, which Japan Post's own map reads as transit.
  if (/^processing at (?:the )?delivery post office[.!]?$/i.test(value)) return 'in_transit';
  // The same office keeping the item before its round, Japan Post's "Retention" as Track123 relays it: transit, as Japan
  // Post's own map reads it.
  if (/^retention[.!]?$/i.test(value)) return 'in_transit';
  // Sagawa's status column, each step behind its arrow at times, "↓" for those done and "⇒" for the last: the collection, the
  // transport, the round and the delivery done.
  // A bare collection can also be the last leg's, after the landing: it is read further down.
  const sagawa = /^(?:[↓⇒](?=集荷)|[↓⇒]?(?!集荷))(集荷|輸送中|配達中|配達完了)$/u.exec(value)?.[1];
  if (sagawa) return ({ 集荷: 'accepted', 輸送中: 'in_transit', 配達中: 'out_for_delivery', 配達完了: 'delivered' } as const)[sagawa];
  // GLS Italy's receiving depot booking the delivery for the next business day, as its own map reads it: the parcel
  // waits there.
  if (/^delivery scheduled for first next business day[.!]?$/i.test(value)) return 'in_transit';
  // An air freight forwarder's milestones, as Ship24 relays them naming no carrier: the shipper's freight collected and
  // received at the origin; then the airline's receipt, its hand-over of the freight to the forwarder after the landing,
  // and the forwarder recovering it, with or without "at" and the place, as Team Worldwide's map reads its "FREIGHT
  // RECOVERED": each a leg on the way.
  if (/^actual pick ?up time[.!]?$|^received at origin[.!]?$/i.test(value)) return 'accepted';
  if (/^received at airline[.!]?$|^handover freight to forwarder[.!]?$|^freight recovered(?: at(?: [^.]{1,60})?)?[.!]?$/i.test(value)) return 'in_transit';
  // GDEX's station scans, the station named by its three-letter code, as its own map reads them when the providers
  // relay them without the carrier.
  if (/^(?:inbound to|outbound from) [a-z]{3} station[.!]?$/i.test(value)) return 'in_transit';
  // "Sendung in Verteilung" machine-translated as "Broadcast in distribution", with the Austrian or German postcode and
  // region of the centre in brackets: the parcel sorted there on its way, as Posta bez hranic reads that wording.
  if (/^broadcast in distribution \([a-z]{2}-\d{4,5} [^()]{1,40}\)$/i.test(value)) return 'in_transit';
  // Anjun's steps in Portuguese, as its own map reads them when the providers relay them without the carrier: the
  // courier terminal abroad receiving the cargo, the parcel's unit closed, the parcel released to wait for the last mile
  // (Anjun's "aguadando", or spelt right) and collected by it, then signed for.
  if (/^recebimento de cargas no armazem courier[.!]?$|^o pacote unitizad[ao] esta finalizad[ao][.!]?$|^pacote liberado (?:aguardando|aguadando) a coleta d[eo] last mile[.!]?$|^coletado por last mile[.!]?$/i.test(value)) return 'in_transit';
  if (/^o pacote foi assinado[.!]?$/i.test(value)) return 'delivered';
  // A parcel signed for, after the self-pickup shelf or a round, as the providers relay a Chinese line's "已签收" in
  // English and as JD's "Your package has been signed for" reads: the recipient has it. A buying agent's warehouse
  // signing for the goods names itself ("signed by warehouse").
  if (/^package has been signed for[.!]?$/i.test(value)) return 'delivered';
  // MRW's delivery address lacking details, as its own map reads it: the wording names no attempt.
  if (/^direccion entrega incompleta[.!]?$/i.test(value)) return 'exception';
  // A return on its way back to the sender, as other unfinished returns.
  if (/^the shipment is handled by a return consolidator[.!]?$/i.test(value)) return 'exception';
  // Relay's notices on Vinted parcels, from the label to the parcel in its hands.
  if (/^awaiting your vinted parcel[.!]?$|^expecting your parcel[.!]?$/i.test(value)) return 'registered';
  if (/^parcel received by relay[.!]?$|^received your parcel[.!]?$/i.test(value)) return 'accepted';
  // Relay's last notice, after its "Available for pickup": the recipient collected the parcel from the shop.
  if (/^collection complete[.!]?$/i.test(value)) return 'delivered';
  // UPS's scan as the parcel leaves the origin country, as UPS's own map reads it. The shared rules read its "Import Scan".
  if (/^export scan[.!]?$/i.test(value)) return 'in_transit';
  // A parcel at its local warehouse, after the central one; the promise of news that follows is no scan.
  if (/^the (?:package|parcel) is in the local warehouse(?:[.!]?$|\. we will come back with details about (?:the next steps|the delivery)[.!]?$)/i.test(value)) return 'in_transit';
  // Metropolitan Warehouse's furniture steps, as its own map reads them: the order, the vendor
  // pickup booked and done, and its hub, which a provider writes as Metro-<Warehouse>-Hub.
  if (/^order registered[.!]?$|^pickup scheduled for \d{1,2}\/\d{1,2}\/\d{2,4}[.!]?$/i.test(value)) return 'registered';
  if (/^pickup completed, no exceptions[.!]?$/i.test(value)) return 'accepted';
  if (/^furniture received by metro-(?:[^-]{1,40}-)?hub[.!]?$/i.test(value)) return 'in_transit';
  // SPX's fleet feed, as a provider relays it in English: its first-mile and last-mile hubs taking the
  // parcel in, as SPX's own maps read FMHub_Received and LMHub_Received.
  if (/^your parcel has been received by (?:pickup|delivery) hub[.!]?$/i.test(value)) return 'in_transit';
  // DHL Parcel's arrival at the depot that delivers it, as a provider relays it: the delivery is still ahead.
  if (/^your package is at its distribution cent(?:er|re)\. we are getting it ready for delivery[.!]?$/i.test(value)) return 'in_transit';
  // BRT's arrival at the delivering branch ("Arrivata in filiale"), as a provider relays it for DPD's
  // parcels delivered in Italy.
  if (/^in filiale[.!]?$/i.test(value)) return 'in_transit';
  // GEODIS Poland's history in its tracker's own English, misspellings included, as a provider relays it under
  // "Pekaes", read as GEODIS Poland's map reads codes 10 to 50: the collection from the sender, a terminal's
  // receipt from the driver, the line-haul out of the collecting terminal and into the delivering one, and
  // the delivery round ("wydanie do dostawy").
  if (/^collected from a shipper[.!]?$/i.test(value)) return 'accepted';
  if (/^entrance to the terminal from the driver[.!]?$|^outboun?d from pickup terminal to the line[- ]?h(?:au|ou)l[.!]?$|^inbound from l?ine[- ]?h(?:au|ou)l to terminal[.!]?$/i.test(value)) return 'in_transit';
  if (/^issued for delivery[.!]?$/i.test(value)) return 'out_for_delivery';
  // SF Express's pickup notice, which goes on to name the courier or its promise to the sender.
  if (/^sf express has received (?:your|the) package\b/i.test(value)) return 'accepted';
  // iMile's scans as aggregators relay them, its 【】 place names cut or dropped.
  // "Your order has been received" after a centre's name, or after the relay's
  // "Received.", is the receipt at a centre in the destination country, as
  // iMile's own map reads it. A wrong address sends the parcel out again; a
  // recipient who cannot be reached closes the delivery and starts the return.
  if (/^order submit+ed[.!]?$/i.test(value)) return 'registered';
  if (/^we have received the shipment from the sender[.!]?$/i.test(value)) return 'accepted';
  // The sender's hand-over, between the consignment's record and a terminal's receipt, as Ship24 relays a Nordic road
  // network's rows.
  if (/^shipment handover by (?:the )?sender[.!]?$/i.test(value)) return 'accepted';
  // An export warehouse receiving the parcel after the origin's sorting centre has sent it on.
  if (/^received at (?:the )?origin warehouse[.!]?$/i.test(value)) return 'in_transit';
  // Scans aggregators relay in the network's words: a checkpoint passed, and the network's receipt of
  // the sender's confirmation that the shipment is being prepared.
  if (/^item has passed a checkpoint[.!]?$/i.test(value)) return 'in_transit';
  if (/^confirmation of preparation of the shipment received[.!]?$/i.test(value)) return 'registered';
  // Yanwen's scan after its pickup, as its own map reads it.
  if (/^processing information input[.!]?$/i.test(value)) return 'accepted';
  // Yanwen's batch hand-over to the carrier and the local carrier's pickup at the destination port, as its own map
  // reads them, and China Post's hand-over to the carrier that flies the item abroad in 17TRACK's English ("送交承运商").
  if (/^(?:batch )?delivery to carrier[.!]?$|^pick up by local carrier at destination port[.!]?$/i.test(value)) return 'in_transit';
  // Landmark Global's hand-over to the postal operator that carries the parcel on, as its own map reads it:
  // the shared rules would read "deposited" as a delivery.
  if (/^item deposited to (?:the )?local postal operator[.!]?$/i.test(value)) return 'in_transit';
  // Correios Brazil's scans in an aggregator's English or Correios' Portuguese for an item posted abroad. Correios'
  // receipt follows the posting and the export, so it is transit here; the recipient still owes customs their tax number.
  // Anjun words the sender's data the same way, under its code "forecast", which its own map reads as a registration.
  // Correios' posting after the counter's cut-off time (PO/09), which Ship24 relays without its code, is a posting too.
  if (/^item posted[.!]?$|^objeto postado(?: apos o horario limite da unidade)?[.!]?$/i.test(value)) return 'accepted';
  if (/^item in transfer - please wait[.!]?$|^objeto em transferencia - por favor aguarde[.!]?$|^item received at the export unit in the country of origin[.!]?$|^item received by the brazilian post[.!]?$|^objeto recebido pelos correios do brasil[.!]?$/i.test(value)) return 'in_transit';
  if (/^need to inform (?:the )?recipient['’]?s cpf\/cnpj[.!]?$|^necessidade de informar (?:o )?cpf\/cnpj do destinatario[.!]?$/i.test(value)) return 'customs';
  // Correios' selection of the item for inspection by the authority (PAR/08), which Ship24 relays without its code:
  // customs, as Correios' own map reads the code.
  if (/^objeto selecionado para fiscalizacao pela autoridade competente[.!]?$/i.test(value)) return 'customs';
  // An import clearance stopped by the declaration's invalid tariff code ("Invalid HSCode"), as a provider relays it after a
  // Cainiao parcel's "Import clearance start": held until the sender corrects it, as CACESA's map reads customs holding a
  // parcel over its documents, not customs at work.
  if (/^invalid hs ?code[.!]?$/i.test(value)) return 'exception';
  // Jadlog's word that it holds the parcel ("Seu produto já está com a Jadlog"), as Ship24 relays it ahead of its
  // "em trânsito": the carrier has taken the parcel in, or collected it from the Jadlog point the sender left it at.
  if (/^seu produto (?:foi coletado no ponto de apoio e )?ja esta com a jadlog[.!]?$/i.test(value)) return 'accepted';
  if (/^(?:received\.|(?:\d\) )?[a-z ]{1,40} cent(?:er|re)) your order has been received[.!]?$|^(?:\S+ )?cent(?:er|re) (?:received|parcel shipped to \S+)[.!]?$|^origin port warehouse receive\b|^the flight has taken off[.!]?$|^(?:\S+ )?dispatch task assigned to da[.!]?$/i.test(value)) return 'in_transit';
  if (/^<bad address>$/i.test(value)) return 'failed_attempt';
  // Speedaf's issue scan ending a delivery round the recipient had moved to another day, as its own map reads it.
  if (/^cause of problem\s*【?\s*rescheduled delivery\s*】?[.!]?$/iu.test(value)) return 'failed_attempt';
  if (/^contact error,? need to return[.!]?$|^start returning\b|^parcel returning[.!]?$|^\S*devolucion\S* order closed[.!]?$/i.test(value)) return 'exception';
  // A forwarder's pallet broken down after the flight's arrival, as a provider relays HuaHan's "拆板中。—Dismantling in
  // progress" with or without its Chinese, and HuaHan's transfer to the last-mile carrier's number ("转单:"), relayed in English.
  if (/^(?:拆板中。—)?dismantling in progress[.!]?$|^re-?route: ?[a-z0-9]{8,35}$/iu.test(value)) return 'in_transit';
  // A forwarder's parcel waiting at the airport for its flight, and that flight taking off, as aggregators relay
  // its English ("Wait for a flight", "The airline has taken off."): on the way, as Lion Parcel's map reads the wait.
  if (/^wait(?:ing)? for (?:a |the )?flight[.!]?$|^the airline has taken off[.!]?$/i.test(value)) return 'in_transit';
  // Its flight taken off in Chinese, with the flight and its times after it ("航班已起飞，实际航班号…，实际起飞时间…，
  // 预计到达时间…"), as a provider relays an Alibaba.com Logistics parcel's.
  if (/^航班已起飞[，,。]/u.test(value)) return 'in_transit';
  // A line's truck taking the parcel from its hub towards the airport, and the hand-over to the airlines after the
  // truck arrived, in the forwarder's English as a provider relays it naming no carrier: "On truck", "Handovered to airlines".
  if (/^on (?:the )?truck[.!]?$|^handovered to (?:the )?airlines?[.!]?$/i.test(value)) return 'in_transit';
  // Suhu's operation centre sending the parcel on, and an office of exchange receiving it, as a provider relays them
  // naming no carrier ("Cargo leaves operation center", "Received at office of exchange"), as Suhu's map reads the first.
  if (/^cargo leaves (?:the )?operation cent(?:er|re)[.!]?$|^received at (?:the )?office of exchange[.!]?$/i.test(value)) return 'in_transit';
  // A facility named by its code, three letters and two digits, receiving the parcel after the flight, as Ship24 relays
  // it on HuaHan's line: "Parcel received by ABC01.". A code names no recipient.
  if (/^parcel received by [a-z]{3}\d{2}[.!]?$/i.test(value)) return 'in_transit';
  // GLS Italy's receiving depot, as a provider relays its notices in "working days" where GLS writes "business days":
  // it serves the recipient's area every so many hours, then books the delivery for the next day. The parcel waits.
  if (/^area served in \d{1,3} hours, we will deliver within the next [a-z]+ (?:business|working) days\.?$|^delivery scheduled for the (?:first )?next (?:business|working) day\.?$/i.test(value)) return 'in_transit';
  // A forwarder's arrival at the destination port, worded as a delivery, also after its Chinese
  // ("picked up at the destination port"), and its order data sent to the last-mile carrier.
  if (/^(?:目的港已提货\s*)?delivery has been made at the destination port[.!]?$|^目的港已提货$/iu.test(value)) return 'in_transit';
  if (/^order information has been sent to [a-z][a-z .-]{1,30}$/i.test(value)) return 'registered';
  // A shipment manifested or allocated to a manifest, with a courier on the way to collect it from the sender: not in hand yet.
  if (/^(?:manifested(?: - out for pick-?up)?|manifest allocated)[.!]?$/i.test(value)) return 'registered';
  // GZYL's destination processing centre taking the cleared parcel and sending it on, in GZYL's own spelling,
  // and a line's scan leaving the named city's centre after import clearance.
  if (/^internation(?:al|all?i?y) package received at processing cent(?:er|re)[.!]?$|^leave the (?:e?mail|[a-z][a-z .'-]{1,30}?) processing cent(?:er|re)[.!]?$/i.test(value)
    && !/^leave the return\b/i.test(value)) return 'in_transit';
  // Mayi Yinfu's parcel booked out of its operations centre, as its own map reads it, and a line's goods leaving
  // that centre, as DHLink's map reads it.
  if (/^(?:已出库(?:[,，]货物离开操作中心)?|货物离开操作中心)$/u.test(value)) return 'in_transit';
  // DPD's data record of the sender's goods issue, before DPD has the parcel, as DPD Germany's and YunExpress's maps read
  // it, in DPD's words or the providers' copy.
  if (/^(?:sender goods issue|goods issue at sender)[.!]?$/i.test(value)) return 'registered';
  // LogoiX's distribution centre taking the parcel in and sending it on to the transport partner, in the English
  // a provider relays, as LogoiX's own map reads "Eingang Verteilzentrum LogoiX, in Bearbeitung" and its "Ausgang".
  if (/^entrance to the logoix distribution cent(?:er|re)(?:, in progress)?[.!]?$/i.test(value)) return 'accepted';
  if (/^exit distribution cent(?:er|re) logoix[.!]?$/i.test(value)) return 'in_transit';
  // Hermes Germany taking the parcel over at the depot it names (TAKEN_OVER_BY_HERMES), as a provider relays it after
  // Hermes's announcement and as Hermes's own map reads it.
  if (/^the shipment (?:has been|was) taken over by hermes in .{1,80}? and is (?:being )?prepared for (?:the )?further shipping[.!]?$/i.test(value)) return 'accepted';
  // Hermes Germany's hub steps in an aggregator's English, and the aggregator's label for an inbound one.
  if (/^shipment added to loading unit[.!]?$|^received at hub: in motherbag[.!]?$|^shipment received[.!]?$|^the shipment (?:has been|was) prepared for (?:the )?further shipping\b/i.test(value)) return 'in_transit';
  // PostNL bagging an item for its line after the sorting centre (status 3178), as a provider relays it on a Spring GDS
  // parcel and as Spring GDS's own map reads it.
  if (/^item is nested to commercial bag[.!]?$/i.test(value)) return 'in_transit';
  // Hermes Germany's delivery to the safe place its recipient booked, which the aggregator pairs with its "Delivered".
  if (/^the shipment was left at a drop-off location[.!]?$/i.test(value)) return 'delivered';
  // A line carrier taking the parcel from the seller's or forwarder's warehouse, as GlobalEco's, ExMate's and Huiyi
  // Logistics' own maps read their "Received by Carrier", and 17TRACK's earlier wording of the airline taking China
  // Post's dispatch after export clearance, "Carrier received shipment", also with the country in brackets: "[CN]".
  if (/^received by carrier(?: \[[a-z]{2}\])?[.!]?$|^carrier received shipment[.!]?$/i.test(value)) return 'in_transit';
  // "Carrier received the shipment" is TopYou's and Chukou1's first scan in their hands, and a line Shouwu writes two hours
  // after the order data, before it has the parcel: a relay that names no carrier is read as the registration none of
  // them is behind, and as transit once a scan has moved the parcel.
  if (/^carrier received the shipment(?: ?, ?last mile number [a-z\d#]{1,40})?[.!]?$/i.test(value)) return 'registered';
  // Landmark Global's hand-over to the destination's postal operator for the last mile, as Landmark's own map reads it.
  if (/^item deposited to local postal operator[.!]?$/i.test(value)) return 'in_transit';
  // Landmark Global's pallet for the crossing, whatever crossing and number it names, as Landmark's own map reads it:
  // "Grouped when pallet scanned to crossing (SLC INTERPOST #1)".
  if (/^grouped when pallet scanned to crossing \([a-z]{3}(?: interpost)? #\d{1,10}\)$/i.test(value)) return 'in_transit';
  // A destination carrier's pre-alert, the sender's data it holds before the parcel reaches it, generated, still
  // without its receipt ("sin recepción") or with the parcel still at the sender, as a provider relays it beside the
  // carrier's Spanish notice of the data. A provider also relays the last caption alone, as Venipak words a parcel its
  // sender still has.
  if (/^carrier pre-?alert\. (?:generated|sin recepcion|at sender)[.!]?$|^at sender[.!]?$/i.test(value)) return 'registered';
  // Venipak's scan at one of its terminals, as its own map reads it, as a provider relays it with the terminal's town
  // after a comma: "At terminal, VILNIUS".
  if (/^at terminal(?:, [^,]{2,40})?[.!]?$/i.test(value)) return 'in_transit';
  // Pitney Bowes's Global Shipping Program steps as aggregators relay them, as its own map reads them: the shipper's data,
  // then its hub measuring, labelling and loading the parcel and sending it abroad. Interpost, which carries it on, requests
  // the final-mile label at the hub's processing scan and hands the parcel to the destination's postal company.
  if (/^tracking details uploaded[.!]?$/i.test(value)) return 'registered';
  if (/^(?:first|second) dimension event[.!]?$|^processing at (?:the )?(?:global )?shipping cent(?:er|re)[.!]?$|^parcel documentation and labell?ing[.!]?$|^container (?:assignment|closed)[.!]?$|^shipped from (?:the )?(?:global )?shipping cent(?:er|re) to (?:international )?destination[.!]?$|^ready to ship\. fml label requested[.!]?$|^interpost handed item over to postal company[.!]?$/i.test(value)) return 'in_transit';
  // Austrian Post's hand-over to its partner on the way abroad, "Übergabe an Kooperationspartner" in its own map, and an
  // item from abroad posted in its country and sent on to Austria, "Postaufgabe im Ausland" and "Sendung ins Zielland
  // unterwegs", in a provider's English.
  if (/^item handed over to subcontractor[.!]?$/i.test(value)) return 'in_transit';
  if (/^item posted abroad[.!]?$/i.test(value)) return 'accepted';
  if (/^item forwarded to destination country[.!]?$/i.test(value)) return 'in_transit';
  // Huahan's hand-over to the delivering carrier, as its own map reads it.
  if (/^has been given to local carrier[.!]?$/i.test(value)) return 'in_transit';
  // Its 上网 after that hand-over, "Internet Access" in a provider's machine translation: the delivering post taking the
  // parcel into its network, as Huahan's own map reads that post's "Posting/collection".
  if (/^internet access[.!]?$/i.test(value)) return 'in_transit';
  // An item sent on to another office or address, as Latvijas Pasts's and India Post's maps read it.
  if (/^item redirected[.!]?$/i.test(value)) return 'in_transit';
  // A sea-freight consolidator's feed to Australia, as 17TRACK relays it: the shipment announced, collected and
  // ordered in China, the vessel's departure, the deconsolidation at the port after clearance and the Australian
  // carrier approving the details it was sent.
  if (/^已预报货件[.。]?$|^订单创建\s*order created[.!]?$/iu.test(value)) return 'registered';
  if (/^货件已揽收[.。]?$/u.test(value)) return 'accepted';
  // JD's domestic tracker, as a provider relays it without the codes JD's own map reads: collected, with or without its
  // courier's name, and a new round agreed with the recipient.
  if (/^您的(?:生鲜|医药冷链)?快件已(?:由[^，,。；;]{1,40})?揽收完成[.。]?$/u.test(value)) return 'accepted';
  if (/^已与收件人约定新的派送时间(?:（[^（）]{1,40}）|\([^()]{1,40}\))?[，,]待再次派送/u.test(value)) return 'in_transit';
  if (/^【atd】\s*大船启航|^【口岸拆包】\s*deconsolidation has been done\b|^【已推送澳洲服务商】\s*shipping information approved[.!]?$/iu.test(value)) return 'in_transit';
  // InPost Spain's labels, as Mondial Relay's map reads them by their codes: the label registered, collected, and at
  // the last depot before the Punto Pack or locker shows it ready.
  if (/^en preparacion[.!]?$/iu.test(value)) return 'registered';
  if (/^recogido por el mensajero[.!]?$/iu.test(value)) return 'accepted';
  if (/^paquete en el destino[.!]?$/iu.test(value)) return 'in_transit';
  // USPS's status for incoming international mail before it scans the item, from the origin post's electronic notice,
  // as its own map reads it.
  if (/^origin post is preparing shipment[.!]?$/i.test(value)) return 'registered';
  // Hrvatska pošta's scans as its own map reads them: the sender's announcement, then the item
  // sent on and received by the post abroad.
  if (/^item announced[.!]?$/i.test(value)) return 'registered';
  if (/^item sent[.!]?$|^item received in destination country[.!]?$/i.test(value)) return 'in_transit';
  // Its office of exchange taking in an item from abroad, as a provider relays it.
  if (/^item received at exchange office[.!]?$/i.test(value)) return 'in_transit';
  // Poste Italiane's intake at a post office or Punto Poste and its delivery round in an aggregator's English,
  // as its own map reads "presa in carico presso il Punto Poste" and "la spedizione è in consegna".
  if (/^the shipment was taken care of at the post office[.!]?$/i.test(value)) return 'accepted';
  if (/^the shipment is on delivery[.!]?$/i.test(value)) return 'out_for_delivery';
  // Chunghwa Post's scans in its own Chinese, as a provider relays them and its own map reads them: the item posted,
  // at the outward office of exchange, and exported.
  if (/^交寄郵件$/u.test(value)) return 'accepted';
  if (/^到達出口互換局$|^已出口[-－–]資料詳如右方$/u.test(value)) return 'in_transit';
  // Its own Italian as Ship24 relays it, in capitals with an apostrophe for the accent: the shipment collected from
  // the sender, then gone on its way.
  if (/^la spedizione e'? stata ritirata presso il mittente[.!]?$/i.test(value)) return 'accepted';
  if (/^la spedizione e'? partita[.!]?$/i.test(value)) return 'in_transit';
  // Mail Boxes Etc. Italy's hub printing the travel document for the next leg, as a provider relays it in capitals two
  // hours before its "La spedizione è partita" at the same hub: on the way.
  if (/^stampato documento di viaggio[.!]?$/i.test(value)) return 'in_transit';
  // An Post's item waiting at the post office it names (code 52), and GLS Italy's delivery round, as their own maps read them.
  if (/^your delivery is in [^,]{1,60}, post office[.!]?$/i.test(value)) return 'ready_for_pickup';
  // An item waiting for its recipient at a post office, as a provider relayed it for one bound for Slovenia.
  if (/^item prepared for pick-up at the post office[.!]?$/i.test(value)) return 'ready_for_pickup';
  // PTT's scans in a provider's English, which names no carrier for them, as PTT's own map reads the Turkish: the item
  // handed to the postman ("Dağıtıcıya Verildi"), nobody at the address and a notice left ("Dağıtım Adreste Yok/Kapalı-
  // Haber Kağıdı Bırakıldı"), and the item waiting at the PTT office the scan names first ("… PTT İşyerinde Bekliyor").
  if (/^handed to the delivery person[.!]?$/i.test(value)) return 'out_for_delivery';
  if (/^delivery not available at address ?\/ ?closed ?- ?notice left[.!]?$/i.test(value)) return 'failed_attempt';
  if (/^[\p{L}' .-]{1,60} ptt waiting at the workplace[.!]?$/iu.test(value)) return 'ready_for_pickup';
  // The destination post's notice and its hold until the recipient pays the import charges, as USPS words them for an item
  // abroad and its own map reads them. A provider repeats the scan's place after USPS's wording.
  if (/^collect for pick ?up(?:, [^,]{1,80})?$/i.test(value)) return 'ready_for_pickup';
  if (/^payment of charges - item being held, addressee being notified(?:, [^,]{1,80})?$/i.test(value)) return 'customs';
  // USPS's round that found no such house number at the address, and its round ended for a redelivery the next business
  // day, as an aggregator relays them with the scan's town and state after a comma and as USPS's own map reads them.
  if (/^(?:no such number|redelivery scheduled for next business day)(?:, [^,]{1,80}){0,2}$/i.test(value)) return 'failed_attempt';
  // USPS's acceptance at its destination facility of a parcel a shipping partner brought there ("Accepted at USPS
  // Facility"), as an aggregator words it with the facility after a comma, and an inbound line's acceptance at
  // destination, as Joom Logistics' and International Bridge's maps read it: a hand-over on the way, not the acceptance.
  if (/^acceptance at destination(?:, [^,]{1,80})?$/i.test(value)) return 'in_transit';
  // The UPU's measure after a missed delivery, the item held at the delivery office while its addressee is notified to
  // collect it, as 17TRACK relays it under its pickup status and as SpeedPAK's own map reads it.
  if (/^the item is being held, addressee being notified[.!]?$/i.test(value)) return 'ready_for_pickup';
  if (/^delivery scheduled during the day[.!]?$/i.test(value)) return 'out_for_delivery';
  // BH Pošta's steps in its own Bosnian, as providers relay them, each marked for export ("Izvoz") or import ("Uvoz"):
  // the acceptance from the sender, the item bagged and sent abroad with its electronic notice; then, in Bosnia and
  // Herzegovina, the office of exchange, the parcel sent to customs and back from it, the dispatch towards the office
  // that delivers it, which the step names, and the arrival there.
  if (/^prijem posiljke od korisnika[.!]?$/i.test(value)) return 'accepted';
  if (/^ubacivanje posiljke u vrecu - izvoz$|^otprema posiljke u inostranstvo(?: \(edi poruka ?\))?$/i.test(value)) return 'in_transit';
  if (/^otprema paketa na carinu - uvoz$/i.test(value)) return 'customs';
  if (/^prispijece posiljke u (?:izmjenicnu|dostavnu) postu - uvoz$|^vracanje posiljke sa carine - uvoz$|^otprema posiljke u uvozu prema: [^:]{1,80}$/i.test(value)) return 'in_transit';
  // Latvijas Pasts' acceptance at a post office, which a provider follows with the office's name.
  if (/^item posted \/ received from customer\b/i.test(value)) return 'accepted';
  // Its export steps after that, as a provider relays them: the logistics centre, the outward office of
  // exchange holding the item for dispatch, and the dispatch before the item leaves Latvia.
  if (/^received at the logistics cent(?:er|re)[.!]?$|^item held at outward office of exchange[.!]?$|^sending the package[.!]?$/i.test(value)) return 'in_transit';
  // The UPU's events in a provider's own words, as it relays them beside the post's: the outward office of exchange
  // holding the item for dispatch (EXD), the destination's inward office of exchange taking it in (EMD), and the
  // item sent on from there towards the office that delivers it.
  if (/^the shipment has been held at the exit exchange point[.!]?$|^entered the exchange point of the destination country[.!]?$|^sent to the delivery point[.!]?$/i.test(value)) return 'in_transit';
  // The origin post's dispatch from its outward office of exchange (UPU's EMC), as a provider relays China Post's
  // after the export release and beside "Departed country of origin".
  if (/^dispatch from outward office of exchange[.!]?$/i.test(value)) return 'in_transit';
  // The destination's inward office of exchange (OE) taking the item in before customs, then sending it on into the
  // domestic network after the import clearance, as a provider relays them for Swiss Post.
  if (/^item received at oe(?: \(oe\))?[.!]?$/i.test(value)) return 'in_transit';
  if (/^item has left oe for domestic \S+(?: \S+)? \(oe\)[.!]?$/i.test(value)) return 'in_transit';
  // The UPU's posting (EMA) in a post's English, as a provider relays POST Luxembourg's: the item taken in, as that
  // post's map reads the code.
  if (/^entry into the postal network[.!]?$/i.test(value)) return 'accepted';
  // A post's notice of its mail to the office of exchange, before the flight, worded either way round, as a provider
  // relays it with no carrier: FSQH's, Shouwu's and JYTWL's maps read it as in transit.
  if (/^office of exchange pre-?alert\/posting[.!]?$|^pre-?alert\/posting at the office of exchange[.!]?$/i.test(value)) return 'in_transit';
  // A departure from the town the row's place names, as a provider relays it with no carrier.
  if (/^left the city[.!]?$/i.test(value)) return 'in_transit';
  // YTO's security scan at a transfer centre, the centre first and the scanner after ("…, security scanning, security
  // check passed, security scanner (outbound … security scanner)"), as a provider relays it: the parcel moves on, as
  // YTO's own map reads its security checks.
  if (/^[^,]{1,60}, security scanning, security check passed(?:, [^,]{1,80})?[.!]?$/i.test(value)) return 'in_transit';
  // BRT's TURMOIL, a public demonstration holding the parcel up (exception in its own map), as Ship24 relays it.
  if (/^turmoil[.!]?$/i.test(value)) return 'exception';
  // SPX's drop-off at a point (DOP_Received) and its confiscation (Start_Confiscation), in SPX's English as a provider
  // relays them, as SPX's own maps read them.
  if (/^your parcel has been received by drop ?off point[.!]?$/i.test(value)) return 'accepted';
  if (/^parcel has entered confiscation process[.!]?$/i.test(value)) return 'exception';
  // Lietuvos paštas' acceptance (ACCEPTED in its own map) as a provider relays it. The shared rules leave a
  // bare receipt unread, since it names no receiver.
  if (/^parcel received[.!]?$/i.test(value)) return 'accepted';
  // A China Post parcel's order and its posting (UPU's EMA, which the shared rules read without the spaces), as Ship24
  // relays them for a parcel AliExpress sends.
  if (/^parcel registered[.!]?$/i.test(value)) return 'registered';
  if (/^posting \/ collection[.!]?$/i.test(value)) return 'accepted';
  // China Post's domestic steps as aggregators relay them, with the cities in Latin script or in brackets: the mail flown
  // from one city to another, the mail or parcel passing through one, landed in one and bound for an office, and its
  // forecast to reach one.
  if (/^(?:邮件|快件)已(?:乘机|搭乘邮航专机)由.{1,60}飞往|^您的(?:邮件|快件)正途经|^邮件到达[^，,]{1,60}[，,]\s*准备发往|^预计【[^】]{1,20}】到达.{1,60}两地距离/u.test(value)) return 'in_transit';
  // China Post's flight and passage, the closing of an export dispatch and the departure from the border port, and the
  // hold at the import office of exchange abroad, in the English China Post's own map gives them, as 17TRACK relays them
  // for a parcel it files under no carrier.
  if (/^(?:passing through|left on a flight|closed into an export dispatch|left the border port)[.!]?$/i.test(value)) return 'in_transit';
  if (/^held at the import office of exchange abroad[.!]?$/i.test(value)) return 'customs';
  // Sagawa's pickup and transfer between its branches, the bare words aggregators relay without the carrier: after the
  // landing for the last leg, as YunExpress's, LJS's and Lindao's maps read the pickup, or after 4PX's operation point
  // in Japan packed the order.
  // So does the request for another delivery day or time its delivery office took: the parcel is still on its way.
  if (/^(?:集荷|輸送中|日時変更受付)$/u.test(value)) return 'in_transit';
  // PTT's acceptance at an office and its transfer between offices, the bare Turkish words aggregators relay without
  // the carrier, as PTT's own map reads them.
  if (/^kabul edildi[.!]?$/i.test(value)) return 'accepted';
  if (/^transfer surecinde[.!]?$/i.test(value)) return 'in_transit';
  // bpost's round on the delivery day, relayed without the carrier after its hand-over for delivery: the postman
  // preparing the round, then the item in distribution, before the delivery (bpost's labels on a provider's and
  // TrackingMore's carrier pages).
  if (/^(?:shipment being prepared by the postman|item in distribution phase)[.!]?$/i.test(value)) return 'out_for_delivery';
  // DoorDash's courier on the way to the door after the parcel reached its local facility, "Heading to you" as Ship24
  // relays DoorDash's feed: DoorDash's own status for a Dasher who has the order and heads to the drop-off.
  // Its courier entering the recipient's area on that round, "Your driver is nearby": DoorDash sends its arrival notice
  // when the Dasher enters the customer's geofence.
  if (/^heading to you[.!]?$|^your driver is nearby[.!]?$/i.test(value)) return 'out_for_delivery';
  // ECMS's pre-alert, in English then Chinese, which may name the shop that sent it: the parcel has yet to reach its
  // origin warehouse.
  if (/^virtual manifest has been received[.!]?(?:\s*(?:[^\s，,。]{1,40}的)?发货预报已收到[，,]?\s*正在等待货物到达我们的始发站仓库[。.]?)?$/iu.test(value)) return 'registered';
  // DHL's arrival in the destination country, relayed in German, as DHL's own map reads it.
  if (/^die sendung ist im zielland\/zielgebiet eingetroffen[.!]?$/i.test(value)) return 'in_transit';
  // InPost's refusal at the door (LMD.9006), as InPost's own map reads it.
  if (/^acceptance refusal[.!]?$/i.test(value)) return 'failed_attempt';
  // A postal item accepted abroad as the receiving post's map reads the UPU event (Canada Post's 4000), and
  // Deutsche Post's posting at a retail outlet, "in der Filiale eingeliefert" in German.
  if (/^international item mailed in originating country[.!]?$/i.test(value)) return 'accepted';
  if (/^the shipment has been posted by the sender at the retail outlet[.!]?$/i.test(value)) return 'accepted';
  // The IPS posting at a counter, with its outbound mark, as a provider relays an origin post's such as HayPost's,
  // and Russian Post's acceptance ("Прием", every attribute of which is an acceptance) in a provider's English.
  if (/^receive item from customer(?: \(otb\))?[.!]?$/i.test(value)) return 'accepted';
  if (/^receiving: simplified pre-filled[.!]?$/i.test(value)) return 'accepted';
  // The destination post's IPS events with their inbound mark, as a provider relays them on a USPS parcel: the office of
  // exchange holding the item without a reason (UPU's EDA), as Pakistan Post's and Japan Post's maps read it, customs
  // having their own rows, and the delivery (EMI).
  if (/^hold item at (?:the )?(?:post )?office of exchange \(inb\)[.!]?$/i.test(value)) return 'in_transit';
  if (/^deliver item \(inb\)[.!]?$/i.test(value)) return 'delivered';
  // Canada Post's new label at a processing plant (0198), between two processing scans.
  if (/^label correction applied[.!]?$/i.test(value)) return 'in_transit';
  // SEUR's receipt at its origin facility (SX001), and Vinted Go's and PostNord's (EN_ROUTE) parcel dropped off by its sender,
  // as their own maps read them.
  if (/^the shipment has been received at the seur facilities of origin[.!]?$|^parcel was dropped off at the (?:locker|parcel shop)[.!]?$|^the shipment item has been dropped off by sender[.!]?$/i.test(value)) return 'accepted';
  // Sending's collection and its departure on the national route, in a provider's English, as Sending's own map reads them.
  if (/^reception in the delegation[.!]?$/i.test(value)) return 'accepted';
  // Boxtal's letter A, waiting for the carrier to collect the parcel, with the carrier's text, as a provider relays
  // it in English: the booking before its collection, as Boxtal's own map reads the letter.
  if (/^waiting for pickup - (?:pickup request|shipment prepared)[.!]?$/i.test(value)) return 'registered';
  if (/^out in national route[.!]?$/i.test(value)) return 'in_transit';
  // Cainiao's origin sorting centre marking a parcel that holds a battery, between its inbound and outbound
  // scans, as a provider relays it: the parcel goes on. So does a parcel the centre moves onto another of Cainiao's
  // lines, a minute before its inbound scan.
  if (/^restricted item - battery item[.!]?$|^cross-solution reroute[.!]?$/i.test(value)) return 'in_transit';
  // FedEx's customs release, which its own map reads as a completed clearance, and a forwarder's in FedEx's words,
  // also without the side it names, as Ship24 relays FedEx's between two of its facilities' scans.
  if (/^international shipment release(?: - (?:import|export))?[.!]?$/i.test(value)) return 'in_transit';
  // DHL Express's delivery scheduled after a hold (AD) and DTDC's label for a processing centre's receipt, as providers
  // relay them without the code or the centre, and as those carriers' own maps read them.
  if (/^shipment is scheduled for delivery[.!]?$|^at processing centre[.!]?$/i.test(value)) return 'in_transit';
  // XLCourier's delivery booking (900), its title and description as a provider relays them, as its own map reads the type.
  if (/^scheduled\. your parcel has been scheduled for delivery[.!]?$/i.test(value)) return 'in_transit';
  // Cainiao's inspection of an import, as a provider relays it days after the import clearance started.
  if (/^we['’]re inspecting your order[.!]?$/i.test(value)) return 'customs';
  // A forwarder's collection at a store, after the order's data and before its warehouse weighs the parcel, as
  // 17TRACK relays it with the store as its place. JS Express's own "Quick Pickup" is a leg in transit, so only this
  // spelling.
  if (/^quick pick-up[.!]?$/i.test(value)) return 'accepted';
  // Straightship's shipper data, then its first scan in Canada and its stations, the town and province in brackets.
  if (/^package information is created in the system[.!]?$/i.test(value)) return 'registered';
  if (/^package received with origin scan warehouse(?: \([^()\d@]+\))?$/i.test(value)) return 'accepted';
  if (/^package is received at a straightship station(?: \([^()\d@]+\))?$/i.test(value)) return 'in_transit';
  // JS Express's steps at its Chinese warehouse between sorting and departure, and its hand-over to the
  // destination's last-mile carrier, as its own map reads them.
  if (/^domestic allocation has begun[.!]?$|^under domestic allocation[.!]?$/i.test(value)) return 'in_transit';
  if (/^delivery to local courier[.!]?$/i.test(value)) return 'in_transit';
  // Its flight leaving the transshipment hub, between the departure and the first landing, as its own map reads it.
  if (/^uplifted from transshipment hub[.!]?$/i.test(value)) return 'in_transit';
  // YunExpress's handler taking the parcel from the airline's cargo terminal after its flight, as its own map reads it.
  if (/^collected at cargo terminal[.!]?$/i.test(value)) return 'in_transit';
  // 4PX's operation point packing a parcel for the carrier that takes it in next, before that carrier's acceptance,
  // as a provider relays 4PX's row in English and Spanish: a warehouse packing the order, as Cainiao's is.
  if (/^packing the operating point[.!]?$|^empacando el punto de operacion[.!]?$/i.test(value)) return 'registered';
  // Maersk's leg as a provider relays it after the first carrier's: the manifest announcing the parcel, then
  // Maersk taking it over in the destination country, the step the first carrier calls its local delivery
  // company's receipt. A parcel relabelled at a facility on the way moves on.
  if (/^shipment manifest received[.!]?$/i.test(value)) return 'registered';
  if (/^parcel received by maersk[.!]?$|^(?:package|parcel) relabell?ed[.!]?$/i.test(value)) return 'in_transit';
  // A consolidator's steps as aggregators relay them: the customer's data on its manifest, its origin
  // hub taking the parcel in, the parcel sent on, and a flight held up, for which results carry no delay flag.
  if (/^customer information manifested[.!]?$/i.test(value)) return 'registered';
  // A line's order and intake as a provider relays them: the order placed with it, after the sender's submission,
  // in English or Chinese, and the parcel in its hands before it leaves the depot for the airport.
  if (/^(?:order has been placed successfully|已成功下单)[.!。]?$/i.test(value)) return 'registered';
  if (/^we have your parcel[.!]?$/i.test(value)) return 'accepted';
  // A booking before any carrier has the parcel: a collection requested or booked, or a carrier still waiting for it.
  if (/^(?:pickup requested|booked|waiting for (?:the )?parcel)[.!]?$/i.test(value)) return 'registered';
  // A carrier's request registered, asking the sender to prepare the order for it: nobody has the parcel yet.
  if (/^the request has been registered\. prepare your order[.!]?$/i.test(value)) return 'registered';
  // An ocean line's booking and its entry in the line's system, before it has the cargo; then, after the vessel's
  // arrival, its terminal receiving the cargo and its warehouse holding it until a delivery appointment is booked.
  if (/^customer booking received[.!]?$|^shipment entered into system[.!]?$/i.test(value)) return 'registered';
  if (/^received at terminal[.!]?$|^shipment in warehouse - awaiting delivery appointment[.!]?$/i.test(value)) return 'in_transit';
  // A container's moves, as a provider relays an ocean line's with the load status after them and another feed's with
  // the voyage: the empty container sent to the shipper for loading, before the line has the cargo; the laden container
  // taken in at the container yard for export, the line's acceptance; then the vessel loaded, a transshipment port
  // discharging or loading it and the port unloading it, all on the way.
  if (/^empty to shipper\. load status: empty[.!]?$/i.test(value)) return 'registered';
  if (/^export received at cy\. load status: laden[.!]?$/i.test(value)) return 'accepted';
  if (/^(?:load on|unload from) vessel \(voyage: [a-z0-9]{2,12}\)$|^full transshipment (?:loaded|discharged)\. vessel: [a-z0-9][a-z0-9 .'-]{1,40}\. voyage: [a-z0-9]{2,12}[.!]?$/i
    .test(value)) return 'in_transit';
  // A forwarder's warehouse scanning the parcel in or out, as aggregators relay SPT Express's rows.
  if (/^item (?:in|out)bound scanning[.!]?$/i.test(value)) return 'in_transit';
  // A forwarder's master air waybill after its bagging, the heading alone as a provider relays it where DHLink's and
  // HHH's rows say the number was received: the parcel is in transit, as their maps read those.
  if (/^master air ?way ?bill (?:number|no\.?)[.!]?$/i.test(value)) return 'in_transit';
  // FedEx's scan status for a parcel it has taken in, with the details aggregators join to it (Ship24 after a comma), as
  // FedEx's own map reads it.
  if (/^in fedex possession(?:[.!]?$|\s*[-—–:,]\s)/i.test(value)) return 'accepted';
  if (/^checked in at origin hub[.!]?$|^parcel received and processing[.!]?$/i.test(value)) return 'accepted';
  // A flight's delay, in English or in Spanish as a provider relays PasarEX's ("Vuelo retrasado").
  if (/^parcel shipped[.!]?$|^(?:airline|flight) delay(?:ed)?[.!]?$|^vuelo (?:retrasado|demorado)[.!]?$/i.test(value)) return 'in_transit';
  // Quantium Solutions' hub steps, which aggregators relay for SingPost's cross-border parcels, as its own map reads them,
  // and its receipt at the destination post, after the despatch from the destination transit centre: Yanwen's copy names
  // it "Arrival at Destination Post".
  if (/^shipment (?:under processing at origin hub|despatched to (?:transshipment hub|overseas)|received at (?:transshipment hub|delivery branch|post office))[.!]?$/i.test(value)) return 'in_transit';
  // Emirates Post's counter intake, its processing after it and its dispatch to the next office or abroad, which
  // a provider relays without the scan codes Emirates Post's own map reads (P-58, CLC55 and P-61, P-1 and P-9).
  if (/^received at counter[.!]?$/i.test(value)) return 'accepted';
  if (/^(?:received - )?shipment under processing[.!]?$|^shipped to [a-z][a-z .'-]{1,40}$/i.test(value)) return 'in_transit';
  // Poste Italiane's intake and its international exchange centre, the end of its sentences as a provider relays them
  // in English ("Presa in carico" + "da un nostro operatore presso l'Ufficio Postale", "In transito" + "presso il
  // Centro Scambi Internazionale").
  if (/^from one of our operators at the post office[.!]?$/i.test(value)) return 'accepted';
  if (/^at the international processing cent(?:er|re)[.!]?$/i.test(value)) return 'in_transit';
  // UBI Smart Parcel's despatch from its origin hub to the transshipment hub, as its own map reads it.
  if (/^item despatched to transshipment hub[.!]?$/i.test(value)) return 'in_transit';
  // DHL eCommerce's US label awaiting the parcel, and the parcel handed to the last-mile partner, as its own map reads them.
  if (/^dhl ecommerce currently awaiting shipment\b/i.test(value)) return 'registered';
  if (/^tendered to (?:the )?delivery service provider\b/i.test(value)) return 'in_transit';
  // ePost Global's pickup from its processing centre and its tender to USPS's international service centre, then
  // USPS's export dispatch there, as a provider relays them.
  if (/^outbound shipment pickup[.!]?$|^tendered to (?:the )?postal service[.!]?$|^international dispatch ready[.!]?$/i.test(value)) return 'in_transit';
  // A bare "parcel handed" is a hand-over to a carrier, which 17TRACK files as a pickup.
  if (/^parcel handed[.!]?$/i.test(value)) return 'accepted';
  // An export consolidator's origin hub taking the parcel in before "processed and ready for export", as a provider
  // relays it for Evri's parcels from abroad.
  if (/^received at (?:the )?origin processing cent(?:er|re)[.!]?$/i.test(value)) return 'accepted';
  // A Chinese post's scans as a forwarder's English copies them, the place in brackets: a processing centre
  // taking the parcel in ("已收寄"), the parcel leaving one ("离开处理中心") and an airline receiving it ("航空公司接收").
  const unplaced = value.replace(/ ?(?:\[[^[\]]{1,60}\]|【[^【】]{1,60}】)$/u, '');
  if (/^[a-z ]{1,40} processing cent(?:er|re) has received it[.!]?$/i.test(unplaced)) return 'accepted';
  // China Post's receipt of the mail without its first character ("国邮政已收取邮件"), as a provider relays it for a
  // Juxi Express parcel: read as the whole wording is.
  if (/^国邮政已收取邮件$/u.test(value)) return 'accepted';
  // The same receipt in English, as a provider translates it and Track123 words it for a domestic parcel.
  if (/^china post has received the (?:item|mail)[.!]?$/i.test(value)) return 'accepted';
  // InPost Italy's titles, each with the sentence after it, as a provider relays them for a Mondial Relay parcel InPost
  // carries in Italy: the shipment created before the parcel reaches InPost's network, then a depot holding it, the wait
  // for its next transfer and its departure from a sorting centre, between the courier's collection and the round.
  if (/^in preparazione la spedizione e stata creata ma il pacco non e ancora stato affidato alla rete inpost[.!]?$/i.test(value)) return 'registered';
  if (/^(?:pacco in deposito(?: il pacco si trova nel nostro deposito, da qui riprendera il suo viaggio)?|pacco in attesa di trasferimento(?: il tuo pacco e in attesa di essere trasferito)?|partito dal centro di smistamento(?: il tuo pacco e partito da uno dei nostri centri di smistamento)?)[.!]?$/i.test(value)) return 'in_transit';
  // WINIT's overseas warehouse packing the order (its PAC), as a provider relays it for the carrier that collects the
  // parcel there, between that carrier's electronic data and the wait for its pickup: the carrier does not have the parcel
  // yet. WINIT's own map reads it as the acceptance, since there WINIT is the carrier.
  if (/^item\(s\) packed[.!]?$/i.test(value)) return 'registered';
  // A Chinese forwarder's arrival at its receiving point ("到达收货点") and departure from its operations centre
  // ("货物离开操作中心") without their first characters, as a provider relays them for a DHL parcel: read as the whole
  // wordings are.
  if (/^达收货点$/u.test(value)) return 'accepted';
  if (/^物离开操作中心$/u.test(value)) return 'in_transit';
  // The same forwarder's steps at the airports, its English in brackets before the Chinese, as a provider relays them: the
  // parcel passing through the port ("过港中"), released after the export inspection to wait for its flight ("查验已放行")
  // and picked up once the pallets are broken down at the destination ("拆板提货中").
  if (/^\[(?:currently passing through the port|inspection completed and released\.?|picking up the goods)\]/i.test(value)) return 'in_transit';
  if (/^(?:(?:the )?(?:parcel|package|shipment) )?leaves (?:the )?processing cent(?:er|re)[.!]?$|^airline received[.!]?$/i.test(unplaced)) return 'in_transit';
  // iMile's scans abroad as a Chinese forwarder copies them, the centre in brackets first: a centre taking
  // the parcel in ("【…】received") and sending it on to the next ("【…】parcel shipped to【…】").
  const centre = /^【[^【】]{1,60}】\s*(.+)$/u.exec(value)?.[1];
  if (centre && /^received[.!]?$|^parcel shipped to ?【[^【】]{1,60}】$/i.test(centre)) return 'in_transit';
  // Helthjem sending a home delivery on to a pickup point, as Ship24 relays it: the parcel prepared for
  // the pickup point, and sorted again before it goes there.
  if (/^pakken (?:din )?behandles for sending til (?:et )?hentested[.!]?$|^pakken sorteres pa nytt før den sendes til (?:et )?hentested[.!]?$/i.test(value)) return 'in_transit';
  // Poczta Polska's Polish rows as providers relay them without the code: the transport (P_PZL), the departure from
  // Poland (P_WYPL) and the receipt in the destination country, all in transit as its map reads its codes.
  if (/^przesyłka w transporcie[.!]?$|^wysłanie przesyłki z polski[.!]?$|^przyjeta w kraju przeznaczenia[.!]?$/i.test(value)) return 'in_transit';
  // DPD Poland's courier collecting a parcel bound abroad, as a provider words it in English. It comes at the minute of
  // DPD Poland's own "Parcel collected", which its map reads as the acceptance. Its partner abroad marks its first
  // transport at the same second from DPD's data, while the parcel is still in Poland.
  if (/^sending a package abroad[.!]?$/i.test(value)) return 'accepted';
  // A cross-border line's pallet scanned at a warehouse on its way, and the parcel cleared at the second of its customs
  // release, as Ship24 relays them. A provider words Israel Post's release "Parcel cleared", as JYTD's map reads it.
  if (/^pallet scan event at warehouse[.!]?$|^parcel (?:has been )?cleared[.!]?$/i.test(value)) return 'in_transit';
  // A customs broker handing the cleared parcel to the carrier that delivers it, as Ship24 relays Asendia's row: on the way.
  if (/^handover by broker to delivery partner[.!]?$/i.test(value)) return 'in_transit';
  // Pro Carrier's hub putting the parcel on a pallet for the line haul, as a provider relays it with its sentence
  // ("Parcel added to pallet/group. Scanned to pallet/load"), in transit as Pro Carrier's own map reads it.
  if (/^parcel added to pallet\/group(?:\. scanned to pallet\/load)?[.!]?$/i.test(value)) return 'in_transit';
  // Veho's own event for a parcel handed in at its facility (`droppedOffAtVeho`), in Ship24's words ("Dropped off at
  // Veho"), in transit as Veho's own map reads it.
  if (/^dropped off at veho[.!]?$/i.test(value)) return 'in_transit';
  // Veho's own event for a delivery that ran into a problem (`packageHadDeliveryIssue`), in Ship24's words ("Package
  // had delivery issue"), an exception as Veho's own map reads it.
  if (/^package had (?:a )?delivery issue[.!]?$/i.test(value)) return 'exception';
  // A forwarder's export clearance, its clock and its Chinese ("出口报关放行") after it: the parcel leaves the country.
  if (/^export cleared (?:&|and) released\b/i.test(value)) return 'in_transit';
  // Aramex New Zealand's courier scanning the parcel on board for the round, as a provider relays it with its sentence
  // ("On Board. Scanned in area … by Courier …"), out for delivery as Aramex's own map reads "Onboard for delivery".
  if (/^on ?board\. scanned in area .{1,80}? by courier\b/i.test(value)) return 'out_for_delivery';
  if (/^warehouse receipt[.!]?$|^(?:package |parcel )received by (?:the )?warehouse[.!]?$|^received by the warehouse[.!]?$|^received in warehouse[.!]?$|^(?:package|parcel) (?:bulk )?received(?: (?:and|&) scanned)? at (?:the )?warehouse[.!]?$|^we['’]ve got it[.!]?$|^received at evri[.!]?$|^received by our network[.!]?$|^acceptance, sent to [a-z ]+$|^shipment received from (?:the )?sender[.!]?$|^china post has received the mail\b|^envio recogido en origen[.!]?$|^first parcel scan along poste italiane['’]s logistic network\b|已收寄|^仓库收货$|^rfid confirmed pick-?up$|^usps in possession of (?:the )?item\b/i.test(value)) return 'accepted';
  if (/^goods leave the operation cent(?:er|re)[.!]?$|^(?:the )?shipment has (?:left|been sent from) (?:the )?origin country[.!]?$|^(?:delivery\. )?your order has been shipped from (?:\d\) )?[a-z ]{1,40} cent(?:er|re)[.!]?$|^nuevo reparto(?:\. concertacion entrega flexible)?[.!]?$|^new delivery, flexible delivery arrangement[.!]?$|^inventory in a warehouse[.!]?$|^hand over to airline[.!]?$|^in lavorazione[.!]?$|^uscita centro postale[.!]?$|^przesyłka w oddziale \w{2,20}[.!]?$|^(?:package |parcel )?(?:left|leaves?|shipped from) the warehouse[.!]?$|^we['’]re processing your parcel at our hub\b|^warehouse\. (?:inbound warehouse|warehouse hub scan|delivery in last mile facilities|ready to hand over to last-mile supplier)[.!]?$|^at destination country\/region[.!]?$|^(?:beladung|entladung)$|^entrance to the terminal from the driver$|^outbou?n?d from pickup terminal to the line ?h[ao]u?l$|^inbound from l?ine ?h[ao]u?l to (?:the )?terminal$|^[\w ]+ warehouse, .{1,80}? processing,? (?:order has been (?:in|out)bounded|assembling operation)$|^received in site[- ]|^exported[.!]?$|^(?:the )?plane has landed[.!]?$|^received by (?:the )?airline[.!]?$|^flight (?:is )?delay(?:ed)?[.!](?:$| the flight scheduled\b)|^wi\s*[–-]\s*intermediate warehouse\. (?:container received|package received at intermediate warehouse)[.!]?$|^delivery branch\. received at distribution branch[.!]?$|^receiving destination mail\. received by distributor[.!]?$|^container reception[.!]?$|(?:邮件|快件)(?:到达|离开)处理中心|航空公司接收|已交承运商运输|已完成分拣|^出口海关\/放行|^启运|^干线中转|^前往下一站$/i.test(value)) return 'in_transit';
  // DHL parcels' delivery planned after the hub's sorting, at a city hub or in a courier's route, as a provider relays it
  // hours before the depot's arrival and the delivery round.
  if (/^delivery planned (?:at the cityhub|in (?:the )?route(?: of the courier)?)[.!]?$/i.test(value)) return 'in_transit';
  // ECMS Express's warehouse abroad, named by its airport's code, sending the parcel on to the local carrier, as a provider
  // relays it between ECMS's tender to that carrier and the carrier's acceptance.
  if (/^outbound from [a-z]{3} warehouse[.!]?$/i.test(value)) return 'in_transit';
  // DHL Paket's parcel sent on to its export handling, as a provider relays it between two of DHL's "prepared for onward
  // transport" scans.
  if (/^forwarded for export handling[.!]?$/i.test(value)) return 'in_transit';
  // DHL Parcel Spain's departure, "Salida de" and its place, as Postal Ninja translates it with the place apart: at the
  // minute of DHL eCommerce Iberia's own departure and of DHL Parcel Netherlands' copy of it.
  if (/^output of[.!]?$/i.test(value)) return 'in_transit';
  // A line's hand-over to the last mile abroad, as providers relay it: "Hand over to last mile", "Handover to LM",
  // 360Lion's English "handover to lastmile" (WSD02) and the Argentine last mile's Spanish beside it, "Recibido(Ya
  // recibió el paquete.)", a second before the station's arrival.
  if (/^hand ?over to (?:last ?mile|lm)[.!]?$|^recibido ?\(ya recibi[oó] el paquete\.?\)$/i.test(value)) return 'in_transit';
  // A first-mile warehouse's steps before iMile's own acceptance, as a provider relays them on iMile's parcels: the
  // order waiting for the warehouse to check the parcel in, then the check-in.
  if (/^order is created, [a-z]{2} is waiting for check-in at the warehouse[.!]?$/i.test(value)) return 'registered';
  if (/^package checked in at warehouse[.!]?$/i.test(value)) return 'accepted';
  // A shipment's data created, as 17TRACK relays it beside "Shipment data has entered the system", before the pickup.
  if (/^(?:the )?shipment was successfully created[.!]?$/i.test(value)) return 'registered';
  // GLS's parcel made ready by its sender for GLS to collect, as Postal Ninja relays it and GLS's own maps read it.
  if (/^(?:the )?parcel was provided by the sender for collection by gls[.!]?$/i.test(value)) return 'registered';
  // BUFFALO's depots in South Africa, as providers relay them: a depot receiving the parcel, as BUFFALO's own map reads
  // "JHB DC Received the parcel", a floor scan, a bag packed there for the next depot, and the parcel sent on.
  if (/^[a-z][a-z ]{1,30}dc received the parcel[.!]?$|^receive in \[[a-z][a-z ]{1,30}dc\]$|^pack completed in \[[a-z][a-z ]{1,30}dc\](?:\[[a-z\d]{1,30}\])?$|^outbound and start the next transfer phase[.!]?$|^floor scan[.!]?$/i.test(value)) return 'in_transit';
  // DHLink's warehouse in China before export, as providers relay it and DHLink's own map reads it: "您的物品已离开华东仓".
  if (/^您的物品已(?:到达|离开).{1,30}仓$/u.test(value)) return 'in_transit';
  // Passport's notice before it has the parcel, and the rows it relays from FleetOptics, as their own maps read them.
  if (/^passport does not have the package yet\. your estimated delivery date will be updated once we receive it[.!]?$/i.test(value)) return 'registered';
  if (/^parcel scanned at [a-z][a-z -]{1,30} terminal[.!]?$/i.test(value)) return 'in_transit';
  if (/^driver started route[.!]?$/i.test(value)) return 'out_for_delivery';
  // A British last-mile courier's round, as a provider relays it between its depot arrival and the delivery, and as
  // YunExpress's own map reads it.
  if (/^driver enroute[.!]?$/i.test(value)) return 'out_for_delivery';
  // A line's parcel on Australia Post's round that day, as UBI Smart Parcel's and DayOne's own maps read it (INF-OFD), and as
  // a provider relays it on a marketplace's parcel without the line's name.
  if (/^with australia post for delivery today[.!]?$/i.test(value)) return 'out_for_delivery';
  // A line's operations center in China at work on the parcel and sending it on, and a gateway's receipt naming the
  // gateway's code ("LAX01"): the parcel is on its way.
  if (/^processing at operations? center[.!]?$|^shipping from operations? center[.!]?$|^cargo leav(?:e|es|ing) (?:the )?operations? center[.!]?$|^shipment received by [a-z]{3}\d{1,3}[.!]?$/i.test(value)) return 'in_transit';
  // Posta Shqiptare's Albanian rows, its own and those it relays from the foreign post, and Ukrposhta's Ukrainian
  // ones, as their own maps read them.
  // JETSPEED's English rows as 17TRACK relays them read as JETSPEED's map reads them.
  // The destination post's scans in China Post's Chinese, such as "到达寄达地处理中心", as China Post's map reads them.
  // Deppon's own sentences, such as "到达…转运场", which its tracker gives with an operation type the providers drop.
  return chinaPostRelayedStage(value) ?? postaShqiptareScanStage(value) ?? ukrposhtaWordingStage(value) ?? imileRelayed(value)
    ?? jetspeedStage(normalizeStatusWording(value)) ?? chinaPostDestinationStage(value) ?? phlpostRelayedStage(value)
    ?? depponRelayedStage(value);
}

/**
 * iMile's own sentences as providers relay them, read as iMile's map reads them: with its centre in 【】 before or
 * inside the sentence ("【Milan center】Your order has been received.", "Your order has been shipped from 【Milan
 * center】."), or in its own phrasing of the driver, iMile's misspelling included ("Your order has assigned delivery drvier.",
 * "Your order has assigned pickup driver.").
 */
function imileRelayed(value: string): Stage | undefined {
  // Or after iMile's step label, as a line relays its German centres: "Delivery, Route not completed.", "Return Handling
  // Process, Shipment received.".
  const labelled = imileLabelledStage(value);
  if (labelled !== undefined) return labelled ?? undefined;
  return /【[^】]+】|\bdrvier\b|^your order has assigned (?:delivery|pickup) driver[.!]?$/iu.test(value) ? imileSentenceStage('', value) ?? undefined : undefined;
}

export function eventStage(description: string): Stage | undefined {
  const classified = classifyEvent(description);
  return classified.stage_source === 'none' ? undefined : classified.stage;
}

// DPD UK's delay notice, the whole sentence, as providers relay it: no scan, as DPD UK's own map reads it, so it
// keeps the stage of the scan before it (`keepStages`), a missed delivery's among others. The shared rules read it
// as transit for the carriers that rely on them.
const DPD_DELAY_NOTICE = /^there has been a delay with your delivery[.!]?$/i;
// Česká pošta's text and email to the recipient, naming the event it reports ("E-mail alert for the addressee - the
// consignment was sent for transportation."): a message, not a movement, as Česká pošta's own map reads its codes
// 42 and 43. The event it names has its own row.
const ADDRESSEE_ALERT = /^(?:sms|e-?mail) alert for the addressee\b/i;
// Its record of the courier's position at a delivery attempt (code QB): no movement, as its own map reads it. The
// attempt's outcome, such as the item left at the post office, has its own row.
const ATTEMPT_POSITION = /^geographical data from the delivery attempt[.!]?$/i;
// China Post's notice that weather or another cause may stretch the item's delivery time ("受台风天气影响，邮件时限可能有所
// 延长…", "受异常天气影响，快件时限…"): a message dated when it was sent, not a scan, which 17TRACK files under generic transit.
// The histories show it in the English of China Post's map.
const DELAY_MESSAGE = /^受[^，,。]{1,30}影响[，,]\s*(?:邮件(?:投递)?|快件)时限可能(?:有所)?延长|^delivery may take longer (?:than usual|because of bad weather)$/i;

// DPD Poland's notices to the recipient, in English and Polish, which 17TRACK files under the codes of the scans
// beside them: messages, not movements, as DPD Poland's own map reads them.
const DPD_PL_NOTICE = /^(?:(?:mail|sms) notification|sent notification|powiadomienie (?:mail|sms)|wysłano powiadomienie)$/i;

// Sameday's notice that the recipient's redirection will be carried out once its courier has the parcel, as Postal
// Ninja and its own tracker word it: "The shipment was redirected. It will be processed according to the request as soon
// as it is handed over to the courier". Sameday's map keeps the stage before it; the shared rules read the courier's
// handover or the processing in it as a movement. A provider relays it in Bulgarian too.
const REDIRECT_NOTICE = /^пратката беше пренасочена\. тя ще бъде обработена според заявката|^the (?:shipment|parcel|package) (?:was|has been) redirected\b.*\bwill be processed (?:according to (?:the |your )?request|as requested)\b/i;

// Shadowfax's note that the order's destination pin code was changed, with the new one, as Ship24 relays it ("Pin code of
// the destination updated to 100000"): a change to the order, not a movement.
const PIN_CODE_UPDATE = /^pin ?code of the destination updated to \d{6}[.!]?$/i;

// The recipient's choice of a DHL ServicePoint in Poland, which 17TRACK relays and which can come before the sender posts
// the parcel: the shared rules read a collection from the sender in it (carriers/dhl-ecommerce-pl).
const POINT_CHOSEN = /^recipient['’]s decision: shipment to be picked up in person in dhl servicepoint[.!]?$/i;
// DHL eCommerce's message to the recipient in Poland, which 17TRACK relays at the recipient's town, before the round.
const RECIPIENT_NOTIFIED = /^notification has been sent to recipient[.!]?$/i;
// InPost UK applying the choices the recipient saved in their account, before it has the parcel or on the way.
const PREFERENCES_APPLIED = /^we['’]ll apply your my account preferences to this parcel delivery[.!]?$/i;

// Customs refusing the parcel, which the shared rules read as an exception: the provider keeps that reading.
const CUSTOMS_REFUSAL = /\brefusal\b|\bfailed to clear\b|\breturn allowed\b/i;

/** A message the shared rules give no stage, whatever code a provider files it under. */
export function isMessageRow(description: string): boolean {
  const wording = description.trim();
  return DPD_DELAY_NOTICE.test(wording) || ADDRESSEE_ALERT.test(wording) || ATTEMPT_POSITION.test(wording) || DELAY_MESSAGE.test(wording)
    || DPD_PL_NOTICE.test(wording) || REDIRECT_NOTICE.test(wording) || PIN_CODE_UPDATE.test(wording) || POINT_CHOSEN.test(wording) || RECIPIENT_NOTIFIED.test(wording)
    || PREFERENCES_APPLIED.test(wording);
}

// A forwarder's feed, as a provider relays it, gives China Post's scans with the town and its six-digit postcode before
// the wording: "示例市 100000, 中国邮政已收取邮件". They are the scan's place, not its words. A review that keys the
// wording with its digits as "#" reads the postcode as one.
const CHINA_POST_TOWN = /^\p{Script=Han}{2,12}\s?(?:\d{6}(?:\d{2})?|#)\s?[,，]\s?(?=\S)/u;
// A provider gives a US line's scans with the town, state and ZIP code before the wording: "SAMPLE CITY,NJ,00000, Shipment
// Received". They are the scan's place, not its words; a review that keys the wording with its digits as "#" reads the ZIP
// code as one.
const US_PLACE_AHEAD = /^[a-z][a-z .'-]{1,40},\s?[a-z]{2},\s?(?:\d{5}(?:-\d{4})?|#),\s?(?=\S)/i;

// Ship24 writes a line's place after the wording and four dashes, "The parcel has reached the parcel center.----Poland
// Example", beside its location. It is the scan's place, not its words.
const PLACE_BEHIND = /^(.*[^\s-])\s?-{4}(?!-).{1,60}$/su;

/** Retain the decision before delivery wording is redacted or a stage is projected. */
export function classifyEvent(description: string, declared?: Stage): { stage: Stage; stage_source: string } {
  // A China Post scan after its town and postcode reads as its wording does.
  const town = CHINA_POST_TOWN.exec(description);
  if (town) return classifyEvent(description.slice(town[0].length), declared);
  const usPlace = US_PLACE_AHEAD.exec(description);
  if (usPlace) return classifyEvent(description.slice(usPlace[0].length), declared);
  const placed = PLACE_BEHIND.exec(description);
  if (placed) return classifyEvent(placed[1]!, declared);
  if (isMessageRow(description)) return { stage: 'pending', stage_source: 'none' };
  const specific = sourceEventStage(description, false);
  if (specific) return { stage: specific, stage_source: 'wording:provider' };
  if (declared) return { stage: declared, stage_source: 'carrier_map' };
  const translated = trackingLanguageStage(description);
  if (translated) return { stage: translated, stage_source: 'wording:language' };
  const broad = sourceEventStage(description);
  if (broad) return { stage: broad, stage_source: 'wording:provider' };
  // The US post's scan abroad, its country after it (`foreignEvent`), reads as its wording does.
  const foreign = foreignEvent(description);
  return foreign ? classifyEvent(foreign.wording) : { stage: 'pending', stage_source: 'none' };
}

// A provider appends the message type and medium to Chronopost's notice to the recipient
// ("… Type du message : Retard Média utilisé : E-mail"). Chronopost's own tracker lists the notice alone.
const NOTICE_DETAILS = /^\.?\s*Type du message\s*:/i;

function relayedNotice(label: string): string {
  return label.startsWith(CHRONOPOST_NOTIFICATION) && NOTICE_DETAILS.test(label.slice(CHRONOPOST_NOTIFICATION.length))
    ? CHRONOPOST_NOTIFICATION : label;
}

// A provider heads Interpost's import clearance with Interpost's status code, "B2C Clearance 4. Customs Import
// cleared". Interpost's own tracker shows the caption alone, as Pitney Bowes's map words it.
const CLEARANCE_STATUS = /^B2C Clearance ?(?:Status ?)?\d{1,3}\. +(?=\S)/i;

// A forwarder's rows that keep its template's place field unfilled, as 17TRACK relays them:
// "LOCATION, Custom Clearance in process - Import", "LOCATION,Batch delivery to carrier". The field names no
// place, and left in front it hides the wording from the rules that read it whole. 17TRACK relays an empty field of
// Spring GDS's rows the same way, as a comma in front: ", ACCEPTANCE".
const UNFILLED_PLACE = /^(?:LOCATION *, *(?=\S)|, *(?=\p{L}))/u;

// A label followed by itself in brackets, whatever the copy's capitals: 17TRACK relays some Juxi Express rows so
// ("Out for Delivery(Out for Delivery)"), and a provider some Chinese rows as a translation it lacks ("飞机进港(飞机进港)").
// The copy is matched whole, so a label with brackets of its own ("… (lastmile tracking number …)(… (…))") is read once too.
const ECHOED = /^(.+?) ?[(（]\1[)）]$/isu;

/** A label without the copy of itself it carries in brackets (`ECHOED`); any other label as it is. */
export function withoutEcho(label: string): string {
  return ECHOED.exec(label)?.[1] ?? label;
}

const EXPLICIT_OFFSET = /(?:Z|[+-]\d{2}:\d{2})$/;
const LOCAL_WALL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

// A forwarder's flight booked for a month and day, in Chinese, English or both, as a provider relays
// one on a GOFO parcel's Chinese leg: "预计11.4航班/Scheduled flight on November 4st".
// Another writes the month and day in Chinese behind its English label: "[Expected Flight]预计12月11号航班".
const BOOKED_FLIGHT = /^(?:预计\d{1,2}\.\d{1,2}航班(?:\s*\/\s*scheduled flight on [a-z]+ \d{1,2}(?:st|nd|rd|th)?)?|scheduled flight on [a-z]+ \d{1,2}(?:st|nd|rd|th)?|\[expected flight\]\s*预计\d{1,2}月\d{1,2}[号日]的?航班)[.!]?$/iu;

// 17FEIA's forecasts of a ship's sailing and of the arrival at the clearance or destination port, each followed by its
// date and, in Ship24's copy, the row's label: written days before, so no scan, as its adapter drops them.
const PORT_FORECAST = /^estimated (?:sail date|arrival at (?:clearance|destination) port on): ?\d{4}-\d{2}-\d{2}\b/i;

// A flight written before it leaves is still to come: no scan, as the lines' own trackers drop it.
// 17FEIA's estimated departure, and the flight DHLink, Intel-Valley, Mayi Yinfu and other forwarders book.
const flightToCome = (label: string): boolean => FLIGHT_ESTIMATE.test(label) || DHLINK_FLIGHT.test(label)
  || intelValleyFlight(label) || MAYIYINFU_FLIGHT.test(label) || BOOKED_FLIGHT.test(label);

// A carrier's schedule, as 17TRACK and Ship24 relay it beside the milestones: an ocean line's estimated vessel departure
// and arrival, each again once updated, and its cargo and documentation cut-offs, and a flight's ETD or ETA, which iMile
// heads "Flight Schedule" as its own adapter leaves it out, and Ocean Network Express's gates to come, as a provider
// relays them. So are MoreLink's days for a ship's sailing and arrival. Each is dated when it is due, often weeks ahead, so it is no scan.
const SCHEDULE = /^(?:estimated vessel (?:departure|arrival)|cfs\/cy cut-off date|customer documentation cut-off)(?: \(last updated\))?$|^\(estimate\) \S|^flight (?:schedule )?et[ad]\b|^预计(?:开船|到港)日期$/i;

// A time or date in brackets with no words, as 17TRACK relays a Juxi Express row between the flight
// being arranged at the airport and the departure, and a provider one dated by month and day ("(10.20)")
// between its departure and arrival: it says nothing happened, so it is no scan.
const BARE_TIME = /^[(（]\s*\d{1,2}\s*[:：.．]\s*\d{1,2}\s*[)）]$/;
// A language's label with nothing after it, as 17TRACK relayed a JCEX row beside the warehouse's receipt.
const EMPTY_LABEL = /^[(（]\s*(?:中文|英文|chinese|english)\s*[:：]\s*[)）]$/i;
// A label with no letter or digit, as a provider relayed a lone "@" beside a place on a Juxi Express parcel: like
// an empty one, it names nothing.
const WORDLESS = /^[^\p{L}\p{N}]+$/u;

// A label the providers leave out of a history: a notice, a flight or schedule still to come, a bare time, an empty
// language label or one without words.
const leftOut = (label: string): boolean => isNotice(label) || flightToCome(label) || PORT_FORECAST.test(label) || SCHEDULE.test(label) || BARE_TIME.test(label)
  || EMPTY_LABEL.test(label) || WORDLESS.test(label);

/** A relayed row's wording before the providers' own changes to it: SunYou's departure without the last-mile number, as SunYou's own result has it. */
const relayedText = (description: unknown): string => sunYouWording(relayedNotice(withoutEcho(text(description)).replace(UNFILLED_PLACE, '')).replace(CLEARANCE_STATUS, ''));

/** A relayed row's wording as shown: a Cainiao step without the carrier's note, as Cainiao's tracker shows it. */
const relayedLabel = (description: unknown): string => withoutCarrierNote(relayedText(description));

/** Whether the providers leave a relayed row out of a history as no scan, as they do while reading it. */
export function relayedRowLeftOut(description: string): boolean {
  const label = relayedLabel(description);
  return label !== '' && leftOut(label);
}

function describe(description: unknown, stage?: unknown): { description: string; stage: Stage; stage_source: string } | null {
  const label = relayedLabel(description);
  if (!label || leftOut(label)) return null;
  // A provider's name for the stage (InTransit), or a catalog stage a carrier's map gave the scan.
  const declared = typeof stage !== 'string' ? undefined : Object.hasOwn(STAGES, stage) ? STAGES[stage]
    : (CATALOG_STAGES as readonly string[]).includes(stage) ? stage as Stage : undefined;
  // Established source semantics (e.g. handoff/negation) remain first. A real
  // provider stage outranks the new intuitive translation fallback. A scan naming
  // a code, a door or a signatory keeps its words: a host shows it only to the
  // parcel's owner (`hasPrivateDeliveryDetails`). A Cainiao step the shared rules
  // read only by its carrier's note ("Tracking number changed", relabelled) is read with it.
  const classified = classifyEvent(label, declared);
  const whole = relayedText(description);
  if (classified.stage_source === 'none' && whole !== label) {
    const noted = classifyEvent(whole, declared);
    if (noted.stage_source !== 'none') return { description: label, ...noted };
  }
  return { description: label, ...classified };
}

/** A timestamp's shape for an error: digits read 9 and letters a, but for ISO's `T` and `Z` (`9999-99-99T99:99:99Z`). */
export function timeShape(time: unknown): string {
  if (typeof time !== 'string') return time === null ? 'null' : typeof time;
  return time.slice(0, 40).replace(/\d/g, '9').replace(/[^\W\dTZ]/g, 'a') || 'empty';
}

export function event(time: unknown, description: unknown, stage?: unknown): CarrierEvent | null {
  const described = describe(description, stage);
  if (!described) return null;
  // Require an explicit offset: universal events can originate in any timezone.
  if (typeof time !== 'string' || !EXPLICIT_OFFSET.test(time)) {
    throw new TypeError(`Tracking event has no valid timezone (${timeShape(time)})`);
  }
  const date = DateTime.fromISO(time, { setZone: true });
  if (!date.isValid) throw new TypeError(`Tracking event has an invalid timestamp (${timeShape(time)})`);
  return { time: date.toUTC().toISO(), ...described };
}

/**
 * Like event(), but a scan without an offset keeps its wall time as local_time
 * instead of failing the whole shipment. Never invents a UTC instant.
 */
export function localEvent(time: unknown, description: unknown, stage?: unknown): CarrierEvent | null {
  if (typeof time === 'string' && EXPLICIT_OFFSET.test(time)) return event(time, description, stage);
  const described = describe(description, stage);
  if (!described) return null;
  if (typeof time !== 'string' || !LOCAL_WALL_TIME.test(time) || !DateTime.fromISO(time, { zone: 'UTC' }).isValid) {
    throw new TypeError(`Tracking event has an invalid timestamp (${timeShape(time)})`);
  }
  return { local_time: time, ...described };
}

// Providers stamp their own notices with the moment they answer. An entry whose wording no
// rule reads, dated that close to the lookup, is a notice whatever its words; a real scan
// that new is kept by the next lookup.
const NOTICE_WINDOW_MS = 5 * 60_000;

function lookupNotice(value: CarrierEvent, now: number): boolean {
  return value.stage_source === 'none' && typeof value.time === 'string'
    && Math.abs(Date.parse(value.time) - now) <= NOTICE_WINDOW_MS;
}

// Steps that can come dated after the lookup, when nothing has happened yet, so the entry
// keeps no time: Cainiao's "Pending shipping by the seller", by its look the time the seller
// has to ship by, and the sentence of GLS's progress bar that points to the detailed tracking
// below, dated by GLS's delivery estimate.
const AHEAD_STEPS = [/^pending shipping by the seller[.!]?$/i, /\bplease see the detailed shipment tracking below[.!]?$/i];

function aheadStep(value: CarrierEvent, now: number): CarrierEvent {
  if (!AHEAD_STEPS.some((step) => step.test(value.description ?? '')) || typeof value.time !== 'string'
    || Date.parse(value.time) - now <= NOTICE_WINDOW_MS) return value;
  const undated = { ...value };
  delete undated.time;
  return undated;
}

const WORDING_KEY = (value: string) => value.trim().replace(/\s+/g, ' ').replace(/[.!]$/, '').toLowerCase();

// Israel Post's lines on mail from abroad, as a provider translates them and 17TRACK relays its Hebrew: the office
// that recorded the step, in capitals, or nothing, then ", - " and the step ("TOKYO INT BAG, - the item has been shipped").
const OFFICE_AHEAD = /^([A-Z0-9][A-Z0-9 .()/&'-]{0,59})?\s*,\s*-\s+(?=\S)/;

// Cainiao's steps at a sorting centre in China, as Ship24 and Postal Ninja relay them, with the centre's town in brackets
// ahead: "[Example Town] Departed from sorting center". Cainiao's own adapter reads the town as the place.
const TOWN_AHEAD = /^\[(\p{Lu}[\p{L} '’]{1,59})\]\s*(?=(?:(?:Processing|Inbound processing|Processing delay|Arrived) (?:at|in)|Departed from|Package not accepted by) (?:the )?sorting cent(?:er|re)[.!]?$)/u;

/** The office or town ahead of a relayed step, Israel Post's or Cainiao's, empty where it leaves none, and the step; undefined for any other wording. */
export function officeAhead(description: string): { office: string; step: string } | undefined {
  const ahead = OFFICE_AHEAD.exec(description) ?? TOWN_AHEAD.exec(description);
  if (!ahead) return undefined;
  const step = description.slice(ahead[0].length);
  return { office: ahead[1]?.trim() ?? '', step: step.charAt(0).toUpperCase() + step.slice(1) };
}

/**
 * The office or town ahead of a step (`officeAhead`), or the empty place left there, out of the wording: it becomes the
 * location of a scan that has none, and the wording as it came stays beside it. The stage was read with it.
 */
function withoutOfficeAhead(value: CarrierEvent): CarrierEvent {
  const ahead = value.description ? officeAhead(value.description) : undefined;
  if (!ahead) return value;
  return { ...value, description: ahead.step,
    ...(ahead.office ? { original_description: value.original_description ?? value.description } : {}),
    ...(ahead.office && !value.location ? { location: ahead.office } : {}) };
}

/**
 * A location that only repeats the scan's wording, as 17TRACK relays a customs step of Juxi Express's, names no place, nor
 * does the sender Chronopost's preparation scan is filed under.
 */
function withoutWordingAsPlace(value: CarrierEvent): CarrierEvent {
  if (!value.location) return value;
  const { location } = value;
  if (![value.description, value.original_description].some((wording) => wording && (WORDING_KEY(wording) === WORDING_KEY(location) || isChronopostSender(wording, location)))) return value;
  const unplaced = { ...value };
  delete unplaced.location;
  return unplaced;
}

// GLS's ParcelShop scan as Postal Ninja relays it, which the wording alone leaves open.
const PARCELSHOP_SCAN = /^the parcel has reached the parcelshop[.!]?$/i;
// A receipt as Postal Ninja relays it with its place apart, "Item received at", which the wording alone leaves open:
// Poste Italiane's intake at a post office, for one.
const RECEIPT_SCAN = /^item received at[.!]?$/i;
const PAST_LABEL = (stage: Stage | undefined) => !!stage && stage !== 'pending' && stage !== 'registered';

/**
 * GLS's ParcelShop scan read by the scans around it: after a carrier scan, the parcel waits for
 * collection; before one, with none earlier, it is the sender's drop-off. Alone it stays unread.
 */
function parcelShopScan(value: CarrierEvent, events: readonly CarrierEvent[]): CarrierEvent {
  const at = instantOf(value);
  if (value.stage_source !== 'none' || !PARCELSHOP_SCAN.test(value.description ?? '') || at === null) return value;
  const carried = (before: boolean) => events.some((other) => {
    const when = instantOf(other);
    return when !== null && (before ? when < at : when > at) && PAST_LABEL(other.stage as Stage | undefined);
  });
  const stage: Stage | undefined = carried(true) ? 'ready_for_pickup' : carried(false) ? 'accepted' : undefined;
  return stage ? { ...value, stage, stage_source: 'wording:provider' } : value;
}

/** A receipt with its place apart read by the scans before it: with none, it is the carrier's intake; after one, it stays unread. */
function receiptScan(value: CarrierEvent, events: readonly CarrierEvent[]): CarrierEvent {
  const at = instantOf(value);
  if (value.stage_source !== 'none' || !RECEIPT_SCAN.test(value.description ?? '') || at === null) return value;
  const carried = events.some((other) => {
    const when = instantOf(other);
    return when !== null && when < at && PAST_LABEL(other.stage as Stage | undefined);
  });
  return carried ? value : { ...value, stage: 'accepted', stage_source: 'wording:provider' };
}

// A scan whose clock nothing placed keeps the provider's UTC label (`label`), which may be up to 14 hours off its
// instant. Dated after a delivery by less than that, a scan on the way cannot be told to come after it: a provider's
// "Arrived" with no place came 3 hours after the destination post's "Final delivery" on its label, 5 hours before it on
// the destination's clock.
const LABEL_SPAN_MS = 14 * 3_600_000;
const ON_THE_WAY: ReadonlySet<string> = new Set(['registered', 'accepted', 'in_transit', 'customs', 'out_for_delivery']);
// FedEx's record of a delivery option the recipient asked for (RR), which can come after a delivery FedEx posted late:
// a request, not a step on the way.
const DELIVERY_OPTION_REQUEST = /^delivery option requested\.?$/i;

/**
 * The scan that gives the parcel's stage: the newest with one, unless only unplaced scans on the way, or delivery
 * options requested, follow a delivery.
 */
function deliveryKept(events: readonly CarrierEvent[]): CarrierEvent | undefined {
  const staged = events.filter((event) => event.stage && event.stage !== 'pending');
  const delivered = staged.findIndex((event) => event.stage === 'delivered');
  const at = delivered > 0 ? instantOf(staged[delivered]!) : null;
  if (at === null) return staged[0];
  const unsure = staged.slice(0, delivered).every((event) => {
    if (DELIVERY_OPTION_REQUEST.test(event.description?.trim() ?? '')) return true;
    const when = instantOf(event);
    return event.time_zone_basis === 'label' && ON_THE_WAY.has(event.stage!) && when !== null && when - at < LABEL_SPAN_MS;
  });
  return unsure ? staged[delivered] : staged[0];
}

// A timeline written to a schedule rather than scanned: rows a fixed time apart, each to within a
// second of the one before, four or more. The step is an hour or more and not a whole number of
// hours, which a copy of one scan read on other clocks, or a row written at one time each day,
// would be. Rows on whole minutes alone are not counted.
const SCHEDULE_ROWS = 4;
const HOUR_MS = 3_600_000;
const SCHEDULE_SLACK_MS = 1_000;

function instantOf(value: CarrierEvent): number | null {
  const clock = value.time ?? (typeof value.local_time === 'string' && value.local_time.length > 10 ? `${value.local_time}Z` : '');
  const at = clock ? Date.parse(clock) : NaN;
  return Number.isFinite(at) ? at : null;
}

/** The instants of the rows a timeline written to a schedule holds, other rows between them or not. */
function scheduled(events: readonly CarrierEvent[]): Set<number> {
  const instants = [...new Set(events.map(instantOf).filter((at): at is number => at !== null))].sort((a, b) => a - b);
  const bySecond = new Map(instants.map((at) => [Math.round(at / 1_000), at]));
  const near = (target: number) => [0, -1, 1].map((shift) => bySecond.get(Math.round(target / 1_000) + shift))
    .find((at) => at !== undefined && Math.abs(at - target) <= SCHEDULE_SLACK_MS);
  const written = new Set<number>();
  instants.forEach((first, index) => {
    for (const second of instants.slice(index + 1)) {
      const step = second - first;
      const offHour = step % HOUR_MS;
      if (step < HOUR_MS || offHour <= SCHEDULE_SLACK_MS || HOUR_MS - offHour <= SCHEDULE_SLACK_MS) continue;
      const chain = [first, second];
      for (let next = near(second + step); next !== undefined; next = near(next + step)) chain.push(next);
      if (chain.length >= SCHEDULE_ROWS && chain.some((at) => at % 60_000)) chain.forEach((at) => written.add(at));
    }
  });
  return written;
}

const GENERIC_TRANSIT = /^on the way[.!]?$/i;

function moment(value: CarrierEvent): string {
  return value.time ?? (typeof value.local_time === 'string' ? value.local_time : '');
}

const dayAlone = (value: CarrierEvent) => !value.time && typeof value.local_time === 'string' && value.local_time.length === 10;

/**
 * Newest first, scans of one instant in the order the provider listed them. A
 * step dated by its day alone, sorted below its day's timed scans, could be any
 * time that day: it goes above the newest of them at an earlier stage, as
 * FedEx's pickup above the shipment information sent that morning.
 */
function newestFirst(events: CarrierEvent[]): CarrierEvent[] {
  if (listsNewestFirst(events) === false) events.reverse();
  const sorted = events.sort((a, b) => moment(b).localeCompare(moment(a)));
  for (const step of sorted.filter(dayAlone)) {
    const rank = PROGRESS[step.stage as Stage];
    if (rank === undefined) continue;
    const earlier = sorted.find((other) => !dayAlone(other) && moment(other).startsWith(`${step.local_time}T`)
      && (PROGRESS[other.stage as Stage] ?? rank) < rank);
    if (!earlier) continue;
    sorted.splice(sorted.indexOf(step), 1);
    sorted.splice(sorted.indexOf(earlier), 0, step);
  }
  return sorted;
}

// Cainiao's order data sent ahead to the last-mile carrier, in Postal Ninja's and other providers' words, is
// neither a scan nor a forecast of one: it keeps the stage of the scan before it, as Cainiao's own map reads it.
const LAST_MILE_NOTICE = /^(?:last-mile delivery forecast|forecast of last-mile delivery by carrier)[.!]?$/i;
// LM Parcel's record of the last-mile carrier's number, in Ship24's words, which keeps the stage before it as LM
// Parcel's own map reads it (carriers/lm-parcel), and the same record in a provider's words on a BenBen parcel.
export const LAST_MILE_NUMBER = /^last mile(?:,\s*tracking number|\s+tracking number:)\s+[A-Z0-9]{5,40}$/i;
/** A provider's note of the destination post's number for the parcel, which it gives beside the line's scans. */
export const LOCAL_POST_NUMBER = /^the local post tracking number for this parcel is [A-Z0-9]{5,40}\. you can use this to track your parcel through the tracking page of the local postal service\.?$/i;
// USPS's closing of a customer's missing-mail search, which a provider follows with the place of the scan.
const RESEARCH_CASE_CLOSED = /^package research case closed(?:, [^,]{1,60}){0,2}$/i;
// DHL Freight's word to the consignee, which DHL's feed relays: of the coming delivery or of a Service Point parcel to
// collect, it does not say which, so it moves nothing (carriers/dhl-freight).
const RECEIVER_NOTIFIED = /^receiver notified[.!]?$/i;
// Cainiao's note of a changed address, at the minute of a failed attempt, which services relay without its code.
const ADDRESS_UPDATED = /^address updated[.!]?$/i;
// DHL eCommerce Netherlands' notice of the delivery's hours in words, which can follow a parcel left at a pickup point
// (carriers/dhl-ecommerce-nl).
const WINDOW_NOTICE = /^notification of (?:time frame|delivery time) has been sent$/i;
const WINDOW_KEEPS: ReadonlySet<string> = new Set(['ready_for_pickup', 'out_for_delivery']);

/**
 * A notice that keeps the stage of the scan before it: Cainiao's last-mile data, LM Parcel's last-mile number, a provider's
 * note of the local post's number, USPS's redelivery reminder and closed search, DPD UK's delay notice, DHL Freight's
 * word to the consignee and Cainiao's changed address.
 */
const keepsStage = (wording: string): boolean => LAST_MILE_NOTICE.test(wording) || LAST_MILE_NUMBER.test(wording.trim())
  || LOCAL_POST_NUMBER.test(wording.replace(/\s+/g, ' ').trim())
  || isUspsRedeliveryReminder(wording)
  || RESEARCH_CASE_CLOSED.test(wording.replace(/\s+/g, ' ').trim()) || DPD_DELAY_NOTICE.test(wording.trim())
  || RECEIVER_NOTIFIED.test(wording.trim()) || ADDRESS_UPDATED.test(wording.trim());

/** A notice with no stage of its own takes the stage of the scan before it, newest first. */
function keepStages(events: CarrierEvent[]): void {
  for (let index = events.length - 2; index >= 0; index--) {
    const event = events[index]!;
    const before = events[index + 1]!.stage;
    if (keepsStage(event.description ?? '') && (event.stage_source ?? 'none') === 'none' && before && before !== 'pending') {
      Object.assign(event, { stage: before, stage_source: 'none' });
    } else if (before && WINDOW_KEEPS.has(before) && WINDOW_NOTICE.test((event.description ?? '').trim())) {
      Object.assign(event, { stage: before, stage_source: 'none' });
    }
  }
}

/**
 * An acceptance in the words of an older row, after the parcel moved, is that scan made again, such as DHL's
 * parcel center of origin sorting a misrouted parcel a second time, which 17TRACK files under its pick-up code as
 * it did the first: transit. A delivery or a return ends a journey, so a parcel posted again is accepted again.
 */
function repeatedAcceptances(events: CarrierEvent[]): void {
  const said = new Map<string, number>();
  let moved = Infinity;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    const at = instantOf(event);
    if (at === null) continue;
    const wording = (event.description ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (event.stage === 'accepted' && moved < at && (said.get(wording) ?? Infinity) < at) event.stage = 'in_transit';
    if (event.stage === 'delivered' || event.stage === 'returned') {
      said.clear();
      moved = Infinity;
      continue;
    }
    if (!said.has(wording)) said.set(wording, at);
    if (event.stage && !['pending', 'registered', 'accepted'].includes(event.stage)) moved = Math.min(moved, at);
  }
}

/** The stage a row's wording or code gave it; `pending` by no rule is none. */
const readStage = (value: CarrierEvent): string | undefined =>
  value.stage && !(value.stage === 'pending' && (value.stage_source ?? 'none') === 'none') ? value.stage : undefined;

/** Whether one place's words are all among another's, as "Example City" in "Example City, FL". */
function withinPlace(one: unknown, other: unknown): boolean {
  const words = (value: unknown) => new Set(comparablePlace(value).split(' ').filter(Boolean));
  const [left, right] = [words(one), words(other)];
  return !left.size || !right.size || [...left].every((word) => right.has(word)) || [...right].every((word) => left.has(word));
}

/**
 * Two rows of one clock and wording that can be copies of one scan: the stage and code each
 * supplies agree, and a row dated by its day alone names the other's place or a part of it,
 * compared without case, accents, spacing or punctuation. A row without one of them can be a copy
 * of a row with it. Rows that disagree are separate scans: two "In transit" steps of one day at two
 * depots, or two "Processed" scans at one instant under other codes. A place does not part two
 * rows at one instant: feeds copying a scan name its place each their own way, a postcode, a
 * hub's code or the country.
 */
function sameScan(left: CarrierEvent, right: CarrierEvent): boolean {
  const agree = (one: string | undefined, other: string | undefined) => !one || !other || one === other;
  return (!dayAlone(left) || withinPlace(left.location, right.location))
    && agree(readStage(left), readStage(right)) && agree(left.provider_code, right.provider_code);
}

/**
 * The words two copies of one scan share. Carriers word one delivery each their own way
 * ("Livraison effectuée", "Delivered"), so a delivery's are its stage; any other scan's are its wording.
 */
function copyWording(value: Pick<CarrierEvent, 'stage' | 'description'>): string {
  return value.stage === 'delivered' ? 'Delivered' : value.description ?? '';
}

// Words any delivery can be given, which say nothing a carrier's own wording does not.
const BARE_DELIVERY = /^(?:(?:the )?(?:package|parcel|item|shipment) )?(?:has been |was )?delivered[.!]?$/i;
const deliveryDetail = (value: CarrierEvent) => (BARE_DELIVERY.test(value.description?.trim() ?? '') ? 0 : 2) + (value.location ? 1 : 0);

/**
 * One scan from two copies: the later copy, with what only the earlier one supplied, as a place a
 * carrier's copy lacks. Of two copies of a delivery in other words, the one that says more is kept
 * instead: wording beyond a bare "Delivered", then a place.
 */
function mergedCopy(earlier: CarrierEvent, later: CarrierEvent): CarrierEvent {
  const richer = WORDING_KEY(earlier.description ?? '') !== WORDING_KEY(later.description ?? '')
    && deliveryDetail(earlier) > deliveryDetail(later);
  const [base, kept] = richer ? [later, earlier] : [earlier, later];
  const scan: CarrierEvent = { ...base };
  for (const [field, value] of Object.entries(kept)) if (value !== undefined && value !== '') scan[field] = value;
  if (!readStage(kept) && readStage(base)) Object.assign(scan, { stage: base.stage, stage_source: base.stage_source });
  return scan;
}

export function result(events: CarrierEvent[], source: UniversalSource, preserveOrder = false): CarrierResult {
  // Wall times sort alongside UTC instants only approximately; providers that
  // omit offsets everywhere pass preserveOrder instead.
  const scans: CarrierEvent[] = [];
  const copies = new Map<string, number[]>();
  const now = Date.now();
  for (const entry of events) {
    const event = withoutWordingAsPlace(withoutOfficeAhead(aheadStep(entry, now)));
    if (lookupNotice(event, now)) continue;
    const key = `${moment(event)}|${copyWording(event)}`;
    const rows = copies.get(key) ?? [];
    const copy = rows.find((index) => sameScan(scans[index]!, event));
    if (copy !== undefined) {
      scans[copy] = mergedCopy(scans[copy]!, event);
      continue;
    }
    copies.set(key, [...rows, scans.length]);
    scans.push(event);
  }
  const written = scheduled(scans);
  // A generic "On the way" beside a specific scan at its instant and place, as FedEx writes it
  // beside "Departed FedEx hub", is a second copy of that scan.
  const at = (event: CarrierEvent) => `${moment(event)}|${event.location ?? ''}`;
  const specific = new Set(scans.filter((event) => !GENERIC_TRANSIT.test(event.description ?? '')).map(at));
  const kept = scans.filter((event) => !written.has(instantOf(event) ?? NaN)
    && !(GENERIC_TRANSIT.test(event.description ?? '') && specific.has(at(event))));
  const ordered = (preserveOrder ? kept : newestFirst(kept)).slice(0, 100);
  const unique = ordered.map((event) => receiptScan(parcelShopScan(event, ordered), ordered));
  keepStages(unique);
  repeatedAcceptances(unique);
  if (!unique.length && written.size) {
    throw new NoHistoryError(source, `${source} relays only a timeline written to a schedule`, { reason: 'written_ahead' });
  }
  // A well-formed reply with no scan left after notices proves nothing about the parcel. It is the provider's answer all the same, no outage.
  if (!unique.length) throw new NoHistoryError(source, 'No usable tracking events', { reason: 'no_usable_scan' });
  const currentEvent = deliveryKept(unique);
  const current = currentEvent?.stage as Stage | undefined;
  // Unknown wording can be displayed, but must not imply movement.
  const status: CarrierStatus = current === 'delivered' ? 'delivered'
    : current === 'registered' || !current ? 'pending'
      : current === 'out_for_delivery' || current === 'ready_for_pickup' ? 'out_for_delivery'
        : ['returned', 'failed_attempt', 'exception'].includes(current) ? 'exception' : 'in_transit';
  return {
    status, current_stage: current ?? 'pending', current_stage_source: currentEvent?.stage_source ?? 'none',
    last_status_text: unique[0]!.description,
    last_update: unique[0]!.time ?? null, expected_delivery: null, timezone: 'UTC',
    ...(source === 'Track718' && kept.length > ordered.length ? { history_truncated: true } : {}),
    tracking_provider: source, events: unique,
  };
}
