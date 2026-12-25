import { DateTime, FixedOffsetZone } from 'luxon';
import { isValidUspsPackageBarcode, normalizeTrackingNumber } from '../../core/detection/index.js';
import { hasGs1CheckDigit, isValidSscc } from '../../core/detection/numericChecksums.js';
import { hasGs1CheckDigitInDigits, isValidGofoEuropeWaybill } from '../../core/detection/prefixedChecksums.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { uspsRoundDelivery } from '../../core/result/round.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, firstOccurrence, isoTime, usStateTimeZone } from '../../core/time/index.js';
import { cleanScalar } from '../../core/transport/text.js';
import { gofoScanZone } from '../gofo/clock.js';
import { isRecord } from '../../core/types.js';
import { countryZones } from '../../places/zones.js';
import { DHLINK_RECORD_ZONE as RECORD_ZONE, usClockReadings } from './clock.js';
import { CLEARED_SHOWN, CONTACT, DELIVERED_NODE, dhlinkEnglish, dhlinkFeed, dhlinkLeftAt, dhlinkNotice, dhlinkRound, dhlinkStage, dhlinkWording, dhlinkWordless,
  type DhlinkFeed, FLIGHT_BOOKED, IMPORT_CLEARED, NEXT_HUB_WORDS, NO_DELIVERY_WORDS, PENDING_DELIVERY, PENDING_SHOWN, withoutPostcodes } from './status.js';

export const PROVIDER = 'DHLink';
// A long history is a few dozen kilobytes.
export const DHLINK_MAX_BYTES = 512 * 1024;
// DHLink numbers, waybills and line providers' numbers: letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,40}$/;
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// The earliest instant a wall clock can stand for: a row still after the read at UTC+14 is written ahead of its time.
const EARLIEST = FixedOffsetZone.instance(14 * 60);
// Some scanners run early.
const CLOCK_SKEW_MS = 3_600_000;
// Stages of a parcel on its way, after which a receipt is no new acceptance.
const MOVED = new Set(['in_transit', 'customs', 'out_for_delivery']);
// A US post office: its state, then the ZIP code ("NY 10001", "NY;10001", "NY, US 10001").
const US_OFFICE = /\b([A-Z]{2})(?:[ ,;]+US)?[ ,;]+\d{5}(?:-\d{4})?\b/;
// A US hub: its town, state and country ("Sampleville, IL, US").
const US_HUB = /,\s*([A-Z]{2})\s*,\s*US$/;
// DHLink's node for the last-mile partner taking the parcel over.
const LAST_MILE_PICKUP = 'TQ001';
// States whose places keep different clocks, so a state does not settle a clock's zone.
const SPLIT_STATES = new Set(['AK', 'AZ', 'FL', 'ID', 'IN', 'KS', 'KY', 'MI', 'ND', 'NE', 'NV', 'OR', 'SD', 'TN', 'TX']);
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
// DHLink's own number, FC and thirteen digits.
const DHLINK_NUMBER = /^FC\d{13}$/;
const STATE_NOT_FOUND = 1;
const STATE_DELIVERED = 3;
const CJK = /[㐀-鿿豈-﫿]/;
// China's provinces and the cities DHLink's lines leave from, as a place part
// writes them in Latin letters, spaced or not ("SHENZHEN", "shen zhen"), after the country's code or not ("CN SHANGHAI").
const CHINA_NAMES = new RegExp(`^(?:cn)?(?:${[
  'anhui', 'beijing', 'chongqing', 'fujian', 'gansu', 'guangdong', 'guangxi', 'guizhou', 'hainan', 'hebei', 'heilongjiang',
  'henan', 'hubei', 'hunan', 'jiangsu', 'jiangxi', 'jilin', 'liaoning', 'shaanxi', 'shandong', 'shanghai', 'shanxi',
  'sichuan', 'tianjin', 'yunnan', 'zhejiang', 'chengdu', 'dongguan', 'foshan', 'fuzhou', 'guangzhou', 'hangzhou', 'huizhou',
  'jinhua', 'nanjing', 'ningbo', 'putian', 'qingdao', 'quanzhou', 'shantou', 'shenzhen', 'suzhou', 'wenzhou', 'wuhan',
  'xiamen', 'yiwu', 'zhengzhou', 'zhongshan', 'zhuhai',
].join('|')})(?:shi|city)?$`);
const COUNTRY = /^[A-Z]{2}$/;
// A country's code alone, once or twice ("DE DE"), as DHL's scans come on a line to Germany.
const COUNTRY_ONLY = /^([A-Z]{2})(?: \1)*$/;
// The airport a line's freight for several countries of the European Union lands at, Amsterdam's: the destination's
// code after it is not its country's.
const SHARED_AIRPORT = 'AMS';
const PLACEHOLDERS = new Set(['', '.', '-', 'none', 'null', 'unknown', 'system']);
// A forwarder's name a warehouse can write as its place ("SAMPLEEXP", "Sample Logistics"): it names no place.
const FORWARDER = /(?:exp|express|logistics)$/;
// The postcode of a place: a ZIP code after its state, a British or Canadian one, else a number that ends a part.
const PLACE_POSTCODES = [/\b[A-Z]{2}[ ,;]+(\d{5}(?:-\d{4})?)\b/, /\b([A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}|[A-Z]\d[A-Z] ?\d[A-Z]\d)\b/,
  /(?:^|[,;])(?:[^\d,;]*\p{L}[^\d,;]* )?\s*(\d{4,6}(?:-\d{4})?)\s*(?:[,;]|$)/u];
// Who took the parcel, after a relayed post's label for them.
const SIGNER = /(?:签收人|代收人|signed (?:for )?by)\s*[:：]?\s*([^,，。;；:：()（）]{2,80})/i;
// Who the parcel is for, after the same post's label for them.
const RECIPIENT = /收件人\s*[:：]\s*([^,，。;；:：()（）]{1,80})/;
const NO_SIGNER = /^(?:signed|signature|none|null|n\/?a|unknown|本人|已签收|-+)$/i;
// A signature's picture, which is no detail to show.
const LINK = /(?:signature[:：]?\s*)?https?:\/\/\S+/gi;

/**
 * DHLink's last-leg partners. The reply gives the last leg's number
 * (`lastTurnNo`) but names no partner, so the partner is read from the
 * number's whole layout, and its check digit where `valid` checks one. A number no layout fits gives no hand-off.
 * `countries` keeps a layout other carriers share to the parcels bound where it is the partner's.
 * `beijingClock` marks a partner whose scans DHLink relays on its own
 * Beijing clock rather than the scan's, and `townClock` one whose line also
 * has rows on their US town's clock, told by how the row writes the town
 * (`usTown`) and when DHLink recorded it (`spacedTownsLocal`). `scanZone` gives the clock the partner keeps at such a town, or
 * for a wording without a place, which wins over Beijing's.
 * `townsOnBeijing` marks a partner whose scans, the rows that name a town, are on
 * Beijing's clock while DHLink's own rows of the line keep the destination's.
 */
export const DHLINK_LAST_LEGS: readonly {
  readonly carrier: string; readonly number: RegExp; readonly valid?: (number: string) => boolean; readonly countries?: readonly string[];
  readonly beijingClock?: true; readonly townClock?: true; readonly townsOnBeijing?: true;
  readonly scanZone?: (town: string, description: string) => string | null;
}[] = [
  // SwiftX's own numbers: SWX and eighteen digits, the layout `swiftx-1` claims. Its
  // relayed rounds and deliveries are recorded before a US reading of their clocks.
  { carrier: 'swiftx', number: /^SWX\d{18}$/, beijingClock: true },
  // GOFO's US waybills: GFUS and fourteen digits, the layout `gofo-1` claims. DHLink's own rows of
  // the line are on Beijing time, but its copies of GOFO's scans come from two feeds, one on Beijing
  // time and one with GOFO's own digits, and the rows of the landing are on their airport's clock.
  { carrier: 'gofo', number: /^GFUS\d{14}$/, beijingClock: true, townClock: true, scanZone: gofoScanZone },
  // DPD Switzerland's parcel numbers: fourteen digits from its depots 0600 to 0619.
  { carrier: 'dpd', number: /^06[01]\d{11}$/ },
  // USPS's package barcodes (IMpb) with their check digit, as LiBaoTongXu's US line gives the last leg.
  { carrier: 'usps', number: /^(?:9[1-5]\d{20}|9[2-4]\d{24})$/, valid: isValidUspsPackageBarcode },
  // YWE's numbers with their check digit, the layout `ywe-1` claims, as a line to the US gives the last leg.
  // DHLink copies its scans on Beijing time, under the state alone ("IL, US").
  { carrier: 'ywe', number: /^YWE\d{14}$/, valid: hasGs1CheckDigitInDigits, beijingClock: true },
  // GOFO's Dutch waybills with their check digit, the layout `gofo-nl-1` claims, as a line to the Netherlands gives it.
  { carrier: 'gofo-nl', number: /^GFNL\d{14}$/, valid: isValidGofoEuropeWaybill },
  // Sameday's `1XL` and eleven digits, the layout `sameday-3` claims, as a line to Bulgaria gives it.
  { carrier: 'sameday', number: /^1XL\d{11}$/ },
  // Canada Post's sixteen-digit parcel PINs with their GS1 digit, a length other carriers share, on a parcel bound for Canada.
  { carrier: 'canada-post', number: /^\d{16}$/, valid: hasGs1CheckDigit, countries: ['CA'] },
  // Poste Italiane's domestic codes, the layout `poste-italiane-sda-domestic` claims, on a parcel bound for Italy.
  { carrier: 'poste-italiane', number: /^[139]C\d{4}[A-Z]\d{6}$/, countries: ['IT'] },
  // Its international codes, as `poste-italiane-2` claims them: DHLink can hold no scan of Poste's.
  { carrier: 'poste-italiane', number: /^5P[A-Z0-9]{11}$/, countries: ['IT'] },
  // GOFO's Italian and French waybills with their check digit, as `gofo-it-1` and `gofo-fr-1` claim them.
  { carrier: 'gofo-it', number: /^GFIT\d{14}$/, valid: isValidGofoEuropeWaybill },
  { carrier: 'gofo-fr', number: /^GFFR\d{14}$/, valid: isValidGofoEuropeWaybill },
  // DHL's German parcel numbers, serial shipping codes under its own prefix, on a parcel bound for Germany.
  { carrier: 'dhl', number: /^0034043[345]\d{12}$/, valid: isValidSscc, countries: ['DE'] },
  // CTT Express's twenty-two digits, the layout `ctt-express-3` claims, on a parcel bound for Spain.
  { carrier: 'ctt-express', number: /^00\d{4}00\d{14}$/, countries: ['ES'] },
  // The Swedish post's own numbers. DHLink copies PostNord's scans, the rows that name a town, on Beijing's clock.
  { carrier: 'postnord', number: /^[A-Z]{2}\d{9}SE$/, valid: isValidS10TrackingNumber, countries: ['SE'], townsOnBeijing: true },
  // Royal Mail's S10 numbers, the layout `royal-mail-1` claims: Parcelforce's prefixes are left out.
  { carrier: 'royal-mail', number: /^(?!E|CP|GI)[A-Z]{2}\d{9}GB$/, valid: isValidS10TrackingNumber, countries: ['GB'] },
];

/** A number DHLink's tracker can be asked for; anything else is not sent. */
export function normalizeDhlinkNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'DHLink tracking numbers are 8 to 40 letters and digits');
  return number;
}

/** An optional text field; an object or array is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 500): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new SchemaError(PROVIDER, `DHLink returned an invalid ${key}`);
  return cleanScalar(value, maxLength);
}

/** A row's text with its postcodes and the contact or signature details after its words. */
function wholeOf(info: string): string {
  return info.replace(LINK, '').replace(/\s+/g, ' ').replace(/[\s,，;；:：(（]+$/, '').trim();
}

/** The words of a place part before the first one holding a digit: a postcode or a street number. */
function beforeDigits(part: string): string {
  const words = part.split(' ');
  const index = words.findIndex((word) => /\d/.test(word));
  return (index < 0 ? words : words.slice(0, index)).join(' ');
}

/**
 * Mainland China's airports with international cargo flights, by IATA code ("PVG"). A list rather than the
 * gazetteer, which the browser entry cannot load.
 */
const CHINA_AIRPORTS = new Set(['PVG', 'SHA', 'PEK', 'PKX', 'CAN', 'SZX', 'HGH', 'NGB', 'XMN', 'FOC', 'CTU', 'TFU', 'CKG', 'CGO',
  'TSN', 'WUH', 'NKG', 'TAO', 'TNA', 'SHE', 'DLC', 'CSX', 'KMG', 'XIY', 'HFE', 'NNG', 'URC', 'HRB', 'SJW', 'TYN', 'WNZ', 'YIW']);
const chinaAirport = (part: string): boolean => CHINA_AIRPORTS.has(part);
// A place that is an airport's code, with or without a country ("AMS", "LAX, US").
const AIRPORT = /^[A-Z]{3}(?:,|$)/;

// US towns the lines' feeds cut or write without the state that tells them from others: the airports' towns their
// landings name, GOFO's hub in Indiana (IND.H) and its station in Missouri.
const SHORT_TOWNS: Readonly<Record<string, string>> = {
  YORK: 'New York', 'FRANKLIN PARK': 'Franklin Park, IL', INDH: 'Lebanon, IN', LEBANON: 'Lebanon, IN', 'SAINT LOUIS': 'St. Louis, MO', 'ST LOUIS': 'St. Louis, MO',
};
const SHORT_TOWN = /^(?:York|Franklin Park|INDH|Lebanon|Saint Louis|St Louis)(?=, *US$)/i;

/**
 * A row's place without its postcode, placeholder or forwarder's name, and
 * whether it is in China. Feeds append the destination's code to Chinese places
 * ("广州市,GB", "SHENZHEN, US"), Chinese airports' codes too ("PVG, US"), and a
 * code alone names no place.
 */
function placeOf(raw: string): { location: string; china: boolean } {
  const parts = withoutPostcodes(raw.replace(SHORT_TOWN, (name) => SHORT_TOWNS[name.toUpperCase()]!)).split(/[,;]/).map((part) => beforeDigits(part.trim()))
    .filter((part) => !PLACEHOLDERS.has(part.toLowerCase()) && !FORWARDER.test(part.toLowerCase().replace(/\s+/g, '')));
  const china = CJK.test(raw) || parts.some((part) => CHINA_NAMES.test(part.toLowerCase().replace(/\s+/g, '')) || chinaAirport(part));
  const kept = china || parts.includes(SHARED_AIRPORT) ? parts.filter((part) => !COUNTRY.test(part)) : parts;
  return { location: kept.every((part) => COUNTRY_ONLY.test(part)) ? '' : [...new Set(kept)].join(', '), china };
}

/** A stored row's place as the parser reads it without its postcode, or nothing for a placeholder or a country alone. */
export const dhlinkPlace = (raw: string): string => placeOf(raw).location;

/** The postcode of a place outside China. */
function postcodeOf(raw: string): string | null {
  for (const pattern of PLACE_POSTCODES) {
    const code = pattern.exec(raw)?.[1];
    if (code) return code;
  }
  return null;
}

/** A place with its postcode as a part of its own, before the country. */
function withPostcode(location: string, postcode: string | null): string {
  const parts = location.split(', ');
  if (!postcode) return location;
  const country = parts.length > 1 && COUNTRY.test(parts.at(-1)!) && usStateTimeZone(parts.at(-1)!) === null ? parts.splice(-1) : [];
  return [...parts, postcode, ...country].join(', ');
}

/** A place without the part that is its postcode. */
export const dhlinkTown = (location: string): string => withoutPostcodes(location).split(',').map((part) => part.trim())
  .filter((part) => part && !/^\d{4,6}(?:-\d{4})?$/.test(part)).join(', ');

/** A US town as a row writes it: `local` when the row is on the town's clock, else on Beijing's. */
interface UsTown { name: string; state: string | null; local: boolean }

// A US town of a line's row, DHLink's country behind it: the town alone or with its state right after the comma
// ("Sampleville,US", "Sampleville,IL,US"), or with a space before its state ("Sampleville, IL,US").
const US_TOWN = /^([^,;]{3,}?)(?:,( *)([A-Z]{2}))?, *US$/;

/**
 * The US town of a row's place. The feeds of one line write it differently and keep different clocks: the one that
 * puts a space before the state writes Beijing's, unless `spacedTownsLocal` shows otherwise, the others the town's own,
 * as GOFO's own scans at the same towns show.
 */
function usTown(place: string): UsTown | null {
  const [, name, space, state] = US_TOWN.exec(place) ?? [];
  return name && /\p{L}/u.test(name) ? { name, state: state ?? null, local: !space } : null;
}

// The towns the lines' landings name without a state: O'Hare's, and New York's.
const LANDING_ZONES = new Map([['chicago', 'America/Chicago'], ['franklin park', 'America/Chicago'], ['york', 'America/New_York']]);

interface Scan {
  stamp: string;
  /** The scan with the words its stage is read from and a place without its postcode. */
  event: CarrierEvent;
  /** What the feed's own words say of a node's scan, where they settle something. */
  feed: DhlinkFeed | null;
  /** The row's text as it came, when it says more than the scan's words. */
  whole: string | null;
  /** The contact or signature details after the words, which only one of a scan's rows can give. */
  contact: string | null;
  postcode: string | null;
  /** Ranks the rows that share a clock: DHLink's node, English, a place, a stage, then the longer wording. */
  rank: readonly number[];
  /** A place in China. */
  china: boolean;
  /** The zone of the US state a post office's row names, unless the state spans several. */
  state: string | null;
  /** The US town the row names, and whose clock it is written on. */
  town: UsTown | null;
  /** When DHLink recorded the row, or the read when it does not say. */
  recorded: number;
}

/** The instant DHLink recorded a row, on its Beijing clock; null when the reply does not say. */
function recordedAt(row: Record<string, unknown>): number | null {
  const wall = WALL_CLOCK.exec(text(row, 'createDate', 64));
  return wall ? isoTime(`${wall[1]}T${wall[2]}`, RECORD_ZONE)?.timestamp ?? null : null;
}

// The feed of a line's air freight, told by its air waybill, and its rows of the landing. They and DHLink's nodes among them
// are on Beijing's clock wherever the freight lands.
const AIR_WAYBILL = /^(?:mawb|master airway bill number) received\b/i;
const FREIGHT_LANDING = /^(?:flight arrived, pallet breakdown|pallet deconsolidation|picked up at destination airport|customs released|handed over to last-mile carrier|shipment in transit for trunk transfer)\b/i;
const LANDING_NODES = new Set(['AD001', 'QG002', LAST_MILE_PICKUP]);

// The rows of Pactic, the Hungarian platform a line to south-eastern Europe goes through: its data record, the
// arrival at its hub in Hungary and the line haul from there, on Budapest's clock whatever the destination's.
const PACTIC_ROW = /^(?:data received; data transferred and received by carrier|arrived to hu hub|linehaul transit; parcel has entered the linehaul network)\b/i;
const PACTIC_ZONE = 'Europe/Budapest';

/** Whether a scan's clock had struck in a zone when DHLink recorded it. */
function struck(scan: Scan, zone: string): boolean {
  const time = isoTime(scan.stamp, zone);
  return time !== null && time.timestamp <= scan.recorded + CLOCK_SKEW_MS;
}

/** The zone of a US town by its state, unless the state spans several, or by the landings' towns. */
const townZone = ({ name, state }: UsTown): string | null =>
  (state && !SPLIT_STATES.has(state) ? usStateTimeZone(state) : null) ?? LANDING_ZONES.get(name.toLowerCase()) ?? null;

/**
 * Whether the rows that put a space before their town's state are on the town's clock after all: a line can have that
 * feed alone, with GOFO's digits. DHLink records the feed on Beijing's clock within hours of a scan, before the town's
 * clock strikes the same digits, so one row recorded that early puts them all on Beijing's.
 */
function spacedTownsLocal(scans: readonly Scan[], scanZone: ((town: string, description: string) => string | null) | undefined): boolean {
  return scans.every((scan) => {
    if (!scan.town || scan.town.local || scan.china) return true;
    const zone = scanZone?.(scan.town.name, scan.event.description ?? '') ?? townZone(scan.town);
    return (zone ? [zone] : countryZones('US')).some((each) => struck(scan, each));
  });
}

/**
 * The zone a scan's clock keeps, where DHLink's record shows it. Places in
 * China and every row of a parcel whose last leg relays on Beijing time keep
 * Beijing time, but a row written on its US town's clock (`townClock`). A US
 * post office's row, or a pickup that names the partner's hub, keeps its
 * state's when the row was recorded after that reading. A row recorded before its clock could have
 * struck at the destination, in any of its zones, keeps DHLink's own Beijing
 * time. Null when either clock could be the row's. A partner's own scan
 * outside China keeps the partner's clock (`partner`) when it has struck.
 */
function scanZone(scan: Scan, destination: string, beijingClock: boolean, partner: string | null, townClock: boolean): string | null {
  const fits = (zone: string) => struck(scan, zone);
  if (PACTIC_ROW.test(scan.event.description ?? '')) return fits(PACTIC_ZONE) ? PACTIC_ZONE : null;
  if (!scan.china && partner && fits(partner)) return partner;
  if (!scan.china && townClock && scan.town?.local) {
    const zone = townZone(scan.town);
    if (zone && fits(zone)) return zone;
    // A town whose clock the row does not say keeps its wall clock, unless no US clock had struck when it was recorded.
    if (!zone && countryZones('US').some(fits)) return null;
  }
  if (scan.china || beijingClock) return fits(RECORD_ZONE) ? RECORD_ZONE : null;
  if (scan.state && fits(scan.state)) return scan.state;
  const away = scan.state ? [scan.state] : countryZones(destination);
  return away.length && !away.includes(RECORD_ZONE) && !away.some(fits) && fits(RECORD_ZONE) ? RECORD_ZONE : null;
}

function projectRow(row: unknown, readAt: number, destination: string): Scan | 'ahead' | null {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'DHLink returned an invalid scan');
  const stamp = text(row, 'trackTime', 64);
  const wall = WALL_CLOCK.exec(stamp);
  const local = wall ? `${wall[1]}T${wall[2]}` : '';
  const earliest = local ? firstOccurrence(DateTime.fromISO(local, { zone: EARLIEST })) : null;
  // Luxon rolls 24:00:00 over to the next day; only a clock that reads back unchanged is kept.
  if (!earliest?.isValid || earliest.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) throw new SchemaError(PROVIDER, 'DHLink returned an invalid scan time');
  // A row dated after the read is not a scan yet.
  if (earliest.toMillis() > readAt) return 'ahead';
  const info = text(row, 'info');
  // DHLink's nodes can end their wording with the row's own clock ("Shipment has delivered at …").
  const unclocked = (words: string) => (words.endsWith(` at ${stamp}`) ? words.slice(0, -` at ${stamp}`.length).trim() : words);
  const whole = unclocked(wholeOf(info));
  // A row that says only who signed is staged from that.
  const description = unclocked(dhlinkWording(info)) || whole;
  if (!description || FLIGHT_BOOKED.test(description)) return null;
  const code = text(row, 'nodeCode', 32);
  const name = text(row, 'nodeName', 64);
  const given = text(row, 'place', 200);
  // A line to Canada writes the country alone as CAN, which is Guangzhou's airport elsewhere.
  const place = given === 'CAN' && destination === 'CA' ? 'Canada' : given;
  const { location, china } = placeOf(place);
  const staged = dhlinkStage(code, name, description);
  if (!staged && dhlinkWordless(description)) return null;
  // The clock is set once the scan's rows are pooled.
  const event: CarrierEvent = {
    description: dhlinkEnglish(description) ?? description,
    ...(location ? { location } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  const rank = [name ? 1 : 0, CJK.test(description) ? 0 : 1, location ? 1 : 0, staged ? 1 : 0, description.length];
  // USPS names the office in the place, or else at the end of its wording; the pickup node names the partner's hub.
  const hub = code === LAST_MILE_PICKUP ? US_HUB.exec(place.toUpperCase())?.[1] : undefined;
  const office = hub ?? (US_OFFICE.exec(place.toUpperCase()) ?? US_OFFICE.exec(info))?.[1];
  const state = office && !SPLIT_STATES.has(office) ? usStateTimeZone(office) : null;
  const feed = code ? dhlinkFeed(code, description, unclocked(wholeOf(text(row, 'originalInfo')))) : null;
  return { stamp: local, event, feed, rank, china, state, whole: whole === description ? null : whole,
    contact: CONTACT.exec(whole)?.[0] ?? null, postcode: location && !china ? postcodeOf(place) : null, town: usTown(place),
    recorded: Math.min(recordedAt(row) ?? readAt, readAt) };
}

// The town and state a US partner can write before its wording ("Sampletown IL, "), as UniUni does, with a ZIP code or none.
const TOWN_FIRST = /^([A-Z][A-Za-z .'-]{0,40}) ([A-Z]{2})(?: (\d{5}(?:-\d{4})?))?, /;

/** A relayed wording without the town and state a US partner can write before it. */
function unplaced(description: string | undefined): string {
  return (description ?? '').replace(TOWN_FIRST, '');
}

/**
 * A relayed wording without the town and state before it when the row's place
 * starts with them too, and holds the ZIP code after them, so the place alone names them.
 */
export function dhlinkWithoutTown(description: string, location: string): string {
  const town = TOWN_FIRST.exec(description);
  if (!town || description.length === town[0].length || (town[3] && !location.includes(town[3]))) return description;
  return location.trim().toLowerCase().startsWith(`${town[1]} ${town[2]}`.toLowerCase()) ? description.slice(town[0].length) : description;
}

function copyPlace(event: CarrierEvent): string {
  const town = TOWN_FIRST.exec(event.description ?? '');
  return (event.location || (town ? town[1] + ' ' + town[2] : '')).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// A US place's state, before the country if any ("Sampleville, IL, US", "SAMPLEVILLE, IL").
const PLACE_STATE = /,\s*([A-Z]{2})(?:\s*,\s*US)?$/;

/** Whether two scans' places name different US states. */
function otherStates(left: CarrierEvent, right: CarrierEvent): boolean {
  const state = (event: CarrierEvent) => {
    const named = PLACE_STATE.exec((event.location ?? '').toUpperCase())?.[1];
    return usStateTimeZone(named) ? named : undefined;
  };
  const [one, two] = [state(left), state(right)];
  return !!one && !!two && one !== two;
}

function compatiblePlaces(left: string, right: string): boolean {
  return !left || !right || left === right;
}

function outranks(left: readonly number[], right: readonly number[]): boolean {
  const index = left.findIndex((value, position) => value !== right[position]);
  return index >= 0 && left[index]! > right[index]!;
}

/**
 * The words a scan is shown with: its row's whole text, or DHLink's English for it with that text beside it, then the
 * contact or signature details another row of the scan gives.
 */
function shownWords(scan: Scan, description: string, location: string): Pick<CarrierEvent, 'description' | 'original_description'> {
  const english = scan.whole !== null && dhlinkEnglish(dhlinkWording(scan.whole)) !== undefined;
  const words = dhlinkWithoutTown(english ? description : scan.whole ?? description, location);
  return { description: scan.contact && !words.includes(scan.contact) ? `${words} (${scan.contact})` : words,
    ...(english ? { original_description: scan.whole! } : {}) };
}

const DAY_MS = 86_400_000;
// DHL's words for a failed attempt that takes the parcel to a shop, where it waits for the recipient.
const TO_THE_SHOP = /\bpickup information will follow\b/i;
// GOFO's truck leaving a hub in the US, and the words of DHLink's pending delivery.
const HUB_DEPARTURE = /^departed gofo regional hub\b/i;
const PENDING_WORDS = /^out for delivery\.?$/i;
// The partner's last depot before its round: DHL's delivery base, GOFO's regional facility in Europe, and the destination
// post's delivery office in China Post's words.
const LAST_DEPOT = /\bprocessed in the delivery base\b|^arrived at gofo regional destination facility\b|^arrived at overseas delivery office\b/i;
// A Royal Mail delivery office as a place ("GB SAMPLE DO", "Sample DO, GB"): the last one before the round too.
const DELIVERY_OFFICE = /\p{L} DO(?:, GB)?$/u;
// Stages after a delivery's node that say the partner still has the parcel, or delivers it later.
const STILL_OUT = new Set(['out_for_delivery', 'failed_attempt', 'ready_for_pickup']);
const LATER_LEG = new Set([...STILL_OUT, 'delivered']);
const LATER_SCAN = new Set([...LATER_LEG, 'accepted', 'in_transit', 'customs']);
// Stages after an attempt that say the parcel is at the shop already, or came out again.
const AT_THE_SHOP = new Set<string | null | undefined>(['ready_for_pickup', 'out_for_delivery']);

/**
 * The stage of a delivery's node that the scans around it show was no delivery, or null when it stands. DHLink writes
 * it for a partner's arrival at its station or at the shop where the parcel waits too. The first one after DHL's attempt
 * that sends the parcel to a shop, with no round nor the shop's own row since, is that shop; the next is the collection.
 * It is on its way when a round or an attempt comes later, or another delivery more than a day later, or any other scan
 * so late when no round came in the day before it: closer than that, the clocks of two feeds can put a scan before the
 * delivery after it.
 */
function earlyDelivery(events: readonly CarrierEvent[], index: number): Stage | null {
  const event = events[index]!;
  if (event.provider_code !== DELIVERED_NODE) return null;
  const older = events.slice(index + 1);
  const attempt = older.findIndex((other) => TO_THE_SHOP.test(other.description ?? ''));
  if (attempt >= 0 && !older.slice(0, attempt).some((other) => AT_THE_SHOP.has(other.stage) || other.provider_code === DELIVERED_NODE)) return 'ready_for_pickup';
  const wall = (other: CarrierEvent) => Date.parse(`${String(other.time ?? other.local_time).slice(0, 19)}Z`);
  const rounded = older.some((other) => other.stage === 'out_for_delivery' && wall(event) - wall(other) <= DAY_MS);
  const later = events.slice(0, index).some((other) => other.stage && other.stage_source !== 'none'
    && (((rounded ? LATER_LEG : LATER_SCAN).has(other.stage) && wall(other) - wall(event) > DAY_MS)
      || (STILL_OUT.has(other.stage) && !!event.time && !!other.time && Date.parse(other.time) > Date.parse(event.time))));
  return later ? 'in_transit' : null;
}

/** Who took the parcel, as the delivery's row names them. */
function signerOf(scan: Scan): string | null {
  const signer = SIGNER.exec(scan.contact ?? '')?.[1]?.trim() ?? '';
  return signer && !NO_SIGNER.test(signer) ? signer : null;
}

/** Who the parcel is for, as the newest scan that names them does. */
function recipientOf(scans: readonly Scan[]): string | null {
  return scans.map((scan) => RECIPIENT.exec(scan.contact ?? '')?.[1]?.trim()).find((name) => name && !NO_SIGNER.test(name)) ?? null;
}

/** The delivery a relayed USPS round promises on its scan's day. */
function roundDelivery(scan: Scan, event: CarrierEvent): string | null {
  return typeof event.time === 'string' ? uspsRoundDelivery(scan.feed?.words ?? scan.event.description ?? '', event.time.slice(0, 10)) : null;
}

type Leg = { leg: (typeof DHLINK_LAST_LEGS)[number]; number: string };

/** The parcel's destination country; DHLink writes Britain's code as UK. */
function destinationOf(entry: Record<string, unknown>): string {
  const code = text(entry, 'destCountryCode', 8).toUpperCase();
  return code === 'UK' ? 'GB' : code;
}

/** The partner whose layout the whole number has, for a parcel bound there. */
function legOf(number: string, destination: string): Leg | null {
  const leg = number ? DHLINK_LAST_LEGS.find((candidate) => candidate.number.test(number) && (candidate.valid?.(number) ?? true)
    && (candidate.countries?.includes(destination) ?? true)) : undefined;
  return leg ? { leg, number } : null;
}

/** The last leg, when its number's whole layout is one the table maps. */
function lastLeg(entry: Record<string, unknown>): Leg | null {
  return legOf(normalizeTrackingNumber(text(entry, 'lastTurnNo', 64)), destinationOf(entry));
}

/**
 * The partner that delivers the parcel, under the last leg's number, which can be the number
 * asked. A parcel with none can carry the partner's own number as its tracking number, as
 * SwiftX's do: DHLink relays them under it.
 */
function partnerOf(entry: Record<string, unknown>, tracking: string): Leg | null {
  return text(entry, 'lastTurnNo', 64) ? lastLeg(entry) : legOf(tracking, destinationOf(entry));
}

/**
 * DHLink lists the parcel, under the number asked, without a scan: it holds the order, with its
 * last leg once the line has one, before its warehouse receives the parcel. It still counts the
 * parcel not found, but the number is known.
 */
function listedWithoutScans(entry: Record<string, unknown>, tracking: string): NoHistoryError {
  const partner = partnerOf(entry, tracking);
  return new NoHistoryError(PROVIDER, 'DHLink lists the parcel without scans', { reason: 'listed',
    ...(partner ? { deliveryCarrier: partner.leg.carrier, deliveryTrackingNumber: partner.number } : {}) });
}

/**
 * The reply of `POST /stage-api/trbiz/track/queryTrack` for one number. The
 * search finds a parcel by its tracking number, and by other numbers of the
 * parcel too, so the parcel counts only when the number asked is its tracking
 * number or its DHLink number. Each scan comes once per feed that relays it,
 * in English or Chinese and sometimes in two formats: the rows that share a
 * clock are one scan. The order id, the feeds' ids and the row ids are not read.
 */
export function parseDhlink(payload: unknown, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeDhlinkNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, 'DHLink returned an invalid envelope');
  if (payload.code !== 200) throw new IndeterminateError(PROVIDER, 'DHLink did not complete the lookup');
  const list = isRecord(payload.data) ? payload.data.trackList : undefined;
  if (!Array.isArray(list) || list.length !== 1 || !isRecord(list[0])) throw new SchemaError(PROVIDER, 'DHLink returned an invalid parcel list');
  const entry = list[0];
  const tracking = normalizeTrackingNumber(text(entry, 'trackno', 64));
  const own = normalizeTrackingNumber(text(entry, 'logisticsNo', 64));
  const rows = entry.trackinfoList;
  const noRows = rows === null || rows === undefined || (Array.isArray(rows) && !rows.length);
  // The tracker answers a number it does not know with an empty parcel and counts it not found.
  if (entry.state === STATE_NOT_FOUND && !tracking && !own && noRows) {
    // It answers a parcel's DHLink number the same way when the parcel has another tracking
    // number, and its last leg's number always: for those layouts the answer settles nothing,
    // but the reason tells it from an outage.
    if (DHLINK_NUMBER.test(number)) {
      throw new IndeterminateError(PROVIDER, 'DHLink finds a parcel by its DHLink number only when that is its tracking number', { reason: 'portal_not_found' });
    }
    if (DHLINK_LAST_LEGS.some((leg) => leg.number.test(number))) {
      throw new IndeterminateError(PROVIDER, 'DHLink does not find a parcel by the number of its last leg', { reason: 'portal_not_found' });
    }
    throw new NotFoundError(PROVIDER);
  }
  if (tracking !== number && own !== number) throw new IndeterminateError(PROVIDER, 'DHLink answered with another parcel');
  if (noRows) throw listedWithoutScans(entry, tracking);
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'DHLink returned a parcel without scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'DHLink returned an oversized history');

  const scans = new Map<string, Scan>();
  // The partner's own rows, without a node, by their clock.
  const partnerRows = new Map<string, Scan>();
  const destination = destinationOf(entry);
  let ahead = false;
  for (const row of rows) {
    const scan = projectRow(row, readAt, destination);
    if (scan === 'ahead') ahead = true;
    if (!scan || scan === 'ahead') continue;
    if (!scan.event.provider_code && scan.event.stage && !(partnerRows.has(scan.stamp) && outranks(partnerRows.get(scan.stamp)!.rank, scan.rank))) {
      partnerRows.set(scan.stamp, scan);
    }
    const held = scans.get(scan.stamp);
    // The rows of one scan pool what they show of its clock: a place, and the earliest record.
    const kept = !held || outranks(scan.rank, held.rank) ? scan : held;
    scans.set(scan.stamp, held ? { ...kept, china: held.china || scan.china, state: held.state ?? scan.state,
      contact: kept.contact ?? held.contact ?? scan.contact, town: kept.town ?? held.town ?? scan.town, recorded: Math.min(held.recorded, scan.recorded) } : kept);
  }
  const last = lastLeg(entry);
  // A parcel whose tracking number is the partner's own keeps the clock a parcel with no known last leg has.
  const partner = partnerOf(entry, tracking);
  if (last?.leg.townClock && spacedTownsLocal([...scans.values()], last.leg.scanZone)) {
    for (const { town } of scans.values()) if (town) town.local = true;
  }
  // Newest first, as the tracking page lists them; the clocks sort as written.
  const dated = [...scans.values()].sort((left, right) => (left.stamp < right.stamp ? 1 : left.stamp > right.stamp ? -1 : 0))
    .map((scan) => {
      const partner = scan.event.location && !scan.town?.local ? null : last?.leg.scanZone?.(scan.town?.name ?? '', scan.event.description ?? '') ?? null;
      const zone = scanZone(scan, destination, last?.leg.beijingClock === true, partner, last?.leg.townClock === true);
      return { scan, place: copyPlace(scan.event), zone, time: zone ? isoTime(scan.stamp, zone) : null,
        station: partner !== null && zone === partner && !!scan.event.location };
    });
  // The partner's scans DHLink copies without a place ("Loaded on Vehicle"), after the first that
  // names the partner's station, are on the clock of the station row nearest them.
  const stations = dated.filter((entry) => entry.station);
  for (const entry of stations.length ? dated : []) {
    if (entry.station || entry.scan.event.location || entry.scan.china || entry.scan.stamp <= stations.at(-1)!.scan.stamp) continue;
    const gap = (other: (typeof dated)[number]) => Math.abs(Date.parse(`${other.scan.stamp}Z`) - Date.parse(`${entry.scan.stamp}Z`));
    const zone = stations.reduce((near, other) => (gap(other) < gap(near) ? other : near)).zone!;
    const time = isoTime(entry.scan.stamp, zone);
    if (time && time.timestamp <= entry.scan.recorded + CLOCK_SKEW_MS) Object.assign(entry, { zone, time });
  }
  for (const entry of last?.leg.townsOnBeijing ? dated : []) {
    if (!entry.scan.event.location || entry.scan.china || AIRPORT.test(entry.scan.event.location)) continue;
    const time = isoTime(entry.scan.stamp, RECORD_ZONE);
    if (time && time.timestamp <= entry.scan.recorded + CLOCK_SKEW_MS) Object.assign(entry, { zone: RECORD_ZONE, time });
  }
  for (const entry of dated.some(({ scan }) => AIR_WAYBILL.test(scan.event.description ?? '')) ? dated : []) {
    const { location, description = '', provider_code: node = '' } = entry.scan.event;
    if (entry.zone || (location ? location !== SHARED_AIRPORT : !LANDING_NODES.has(node) && !FREIGHT_LANDING.test(description))) continue;
    const time = isoTime(entry.scan.stamp, RECORD_ZONE);
    if (time && time.timestamp <= entry.scan.recorded + CLOCK_SKEW_MS) Object.assign(entry, { zone: RECORD_ZONE, time });
  }
  // A row without a place between two rows placed in China is in China too: the parcel has not left yet, as when a
  // line's warehouse bags it for the flight between the warehouse's dispatch and the airline's receipt.
  const placed = dated.filter((entry) => entry.scan.event.location || entry.scan.china);
  for (const entry of dated) {
    if (entry.zone || entry.scan.event.location || entry.scan.china) continue;
    const newer = placed.filter((other) => other.scan.stamp > entry.scan.stamp).at(-1);
    const older = placed.find((other) => other.scan.stamp < entry.scan.stamp);
    if (!newer?.scan.china || !older?.scan.china) continue;
    const time = isoTime(entry.scan.stamp, RECORD_ZONE);
    if (time && time.timestamp <= entry.scan.recorded + CLOCK_SKEW_MS) Object.assign(entry, { zone: RECORD_ZONE, time });
  }
  // A US partner's scan can come twice, as UniUni's do: on its hub's wall clock, often after the
  // hub's town, and on UTC. The UTC copy's clock is the other's on a US reading, to the second,
  // before DHLink recorded either: one scan, on that US clock.
  const copies = new Set<(typeof dated)[number]>();
  if (destination === 'US') {
    const rows = dated.map(entry => ({
      entry, wording: unplaced(entry.scan.event.description), utc: Date.parse(entry.scan.stamp + 'Z'),
      readings: usClockReadings(entry.scan.stamp, entry.scan.state),
    }));
    // The source already has one row per wall stamp. Lookup by UTC instant and check its wording and place.
    const utcRows = new Map(rows.map(row => [row.utc, row]));
    for (const local of rows) {
      if (copies.has(local.entry)) continue;
      for (const { zone, time } of local.readings) {
        const copy = utcRows.get(time.timestamp);
        if (!copy || copy.wording !== local.wording || copies.has(copy.entry)
          || !compatiblePlaces(local.entry.place, copy.entry.place)
          || copy.utc > Math.min(local.entry.scan.recorded, copy.entry.scan.recorded) + CLOCK_SKEW_MS) continue;
        Object.assign(local.entry, { zone, time });
        copies.add(copy.entry);
        break;
      }
    }
    // A Beijing-timed record can also have a copy on a partner's US clock.
    const recorded = new Map<string, typeof dated>();
    const key = (event: CarrierEvent, instant: number) => JSON.stringify([event.description, instant]);
    for (const entry of dated) {
      if (!entry.time || entry.zone !== RECORD_ZONE) continue;
      const id = key(entry.scan.event, entry.time.timestamp);
      const group = recorded.get(id) ?? [];
      group.push(entry);
      recorded.set(id, group);
    }
    // DHLink's node for the pending delivery repeats, on Beijing's clock, a scan the partner words itself on the town's
    // ("In Transit to Next Facility"): the partner's words stay, at the node's fuller place.
    for (const node of dated) {
      if (node.scan.event.provider_code !== PENDING_DELIVERY || !node.time || !node.scan.town || node.scan.town.local) continue;
      const own = dated.find((other) => other.scan.town?.local && other.time?.timestamp === node.time!.timestamp
        && other.scan.town.name.toLowerCase() === node.scan.town!.name.toLowerCase());
      if (!own || copies.has(own)) continue;
      own.scan.event = { ...own.scan.event, location: node.scan.event.location! };
      copies.add(node);
    }
    // SwiftX's copy can name its town where DHLink's row names the hub, but a scan in another
    // state is another scan, whatever its wording and clock.
    for (const { entry, readings } of rows) {
      const own = entry.zone && entry.zone !== RECORD_ZONE ? readings.filter(({ time }) => time.timestamp === entry.time?.timestamp) : readings;
      if (own.some(({ time }) => recorded.get(key(entry.scan.event, time.timestamp))
        ?.some(other => other !== entry && !otherStates(other.scan.event, entry.scan.event)))) copies.add(entry);
    }
  }
  // A place naming only the destination country is the parcel's, not the scan's: a Canada line's
  // airline hand-over in China reads "Canada".
  const kept = dated.filter((entry) => !copies.has(entry));
  // Rows on Beijing's clock and on their towns' are in order by their instants, once each row has one.
  if (kept.every((entry) => entry.time)) kept.sort((left, right) => right.time!.timestamp - left.time!.timestamp);
  const events = kept
    .map(({ scan, time }): CarrierEvent => {
      const { location, description = '', ...event } = scan.event;
      const placed = location && !(destination && countryCode(location) === destination) ? { location: withPostcode(location, scan.postcode) } : {};
      const { shown, stage, source } = scan.feed ?? {};
      const words = shownWords(shown ? { ...scan, whole: null } : scan, shown?.description ?? description, placed.location ?? location ?? '');
      return { ...(time ? { time: time.iso } : { local_time: scan.stamp }), ...shown, ...words, ...event, ...placed,
        ...(stage ? { stage, stage_source: source! } : {}) };
    });
  // Rows dated after the read may be scans DHLink wrote early; otherwise only notices came, such as a booked flight.
  if (!events.length && !ahead) throw listedWithoutScans(entry, tracking);
  if (!events.length) throw new IndeterminateError(PROVIDER, 'DHLink has no scans for the parcel yet');
  // A receipt after DHLink moved the parcel on, at another warehouse or the post a line hands it
  // to, takes the parcel along its way: no step back.
  let moved = false;
  for (const event of [...events].reverse()) {
    if (event.stage === 'accepted' && moved) Object.assign(event, { stage: 'in_transit', stage_source: 'carrier_map' });
    else if (event.stage && MOVED.has(event.stage)) moved = true;
  }
  // USPS's label notice takes the stage of the scan before it, with no source of its own, and leaves the label's town
  // out of its place.
  events.forEach((event, index) => {
    if (event.stage || !dhlinkNotice(event.description ?? '')) return;
    delete event.location;
    const before = events.slice(index + 1).find((older) => older.stage && older.stage_source !== 'none')?.stage ?? 'registered';
    Object.assign(event, { stage: before, stage_source: 'none' });
  });
  // DHLink words some of a partner's scans as its node for the round or the delivery, and not always rightly. The
  // feed's words beside the node say what it is, and so does the partner's own row of the same scan, when it comes.
  const worded = new Set<CarrierEvent>(events.filter((_, index) => kept[index]!.scan.feed));
  events.forEach((event, index) => {
    const own = partnerRows.get(kept[index]!.scan.stamp);
    if (!own || !(event.provider_code === PENDING_DELIVERY || (event.provider_code === DELIVERED_NODE && own.event.stage !== 'delivered'))) return;
    // DHLink's words for the node again, from another feed, say no more than the feed's.
    if (worded.has(event) && PENDING_WORDS.test(own.event.description ?? '')) return;
    delete event.original_description;
    Object.assign(event, shownWords(own, own.event.description ?? '', event.location ?? ''),
      { stage: own.event.stage === 'accepted' || own.event.stage === 'registered' ? 'in_transit' : own.event.stage, stage_source: own.event.stage_source });
    worded.add(event);
  });
  // A pending delivery after the round keeps the round: no step back. One after the partner's last depot is the round.
  events.forEach((event, index) => {
    const before = events[index + 1];
    if (event.provider_code === PENDING_DELIVERY && !worded.has(event)
      && (dhlinkRound(events.slice(index + 1)) || LAST_DEPOT.test(before?.description ?? '')
        || [event, before].some((scan) => DELIVERY_OFFICE.test(scan?.location ?? '')))) {
      Object.assign(event, { stage: 'out_for_delivery', stage_source: 'carrier_map' });
    }
  });
  // DHLink words GOFO's truck between two hubs as its pending delivery without the node, too: the round starts at the
  // delivery station, not at a hub's departure.
  events.forEach((event, index) => {
    if ((!event.provider_code || worded.has(event)) && PENDING_WORDS.test(event.description ?? '') && HUB_DEPARTURE.test(events[index + 1]?.description ?? '')) {
      Object.assign(event, { description: NEXT_HUB_WORDS, original_description: event.description, stage: 'in_transit', stage_source: 'carrier_map' });
    }
  });
  // DHLink writes its import clearance in China too, before the flight, where the destination's customs cleared nothing.
  events.forEach((event, index) => {
    if (kept[index]!.scan.china && IMPORT_CLEARED.test(event.description ?? '')) {
      Object.assign(event, { description: CLEARED_SHOWN, original_description: event.description });
    }
  });
  // A pending delivery that is not the round shows DHLink's name of the node, not the round's words.
  for (const event of events) {
    if (event.provider_code === PENDING_DELIVERY && event.stage === 'in_transit' && PENDING_WORDS.test(event.description ?? '')) {
      Object.assign(event, { description: PENDING_SHOWN, original_description: event.description });
    }
  }
  // Without that row, the scans around a delivery's node can show that it was none.
  for (const { event, stage } of events.map((event, index) => ({ event, stage: worded.has(event) || partnerRows.get(kept[index]!.scan.stamp)?.event.stage === 'delivered'
    ? null : earlyDelivery(events, index) }))) {
    if (stage) Object.assign(event, { description: NO_DELIVERY_WORDS[stage] ?? event.description, original_description: event.description, stage, stage_source: 'carrier_map' });
  }

  const newest = events[0]!;
  const current = events.find((event) => event.stage && event.stage_source !== 'none');
  let stage = current?.stage as Stage | undefined;
  let source = current?.stage_source;
  // DHLink counts the parcel delivered even when the last feed's wording says less,
  // unless rows were written ahead of the read, then the count may be too, or the delivery it counts was none.
  const early = events.some((event) => event.provider_code === DELIVERED_NODE && event.stage !== 'delivered')
    && !events.some((event) => event.stage === 'delivered');
  if (entry.state === STATE_DELIVERED && !ahead && !early && stage !== 'delivered' && stage !== 'returned') {
    stage = 'delivered';
    source = 'carrier_map';
  }
  // The round the parcel is on, when it is the current scan and is read on the destination's clock.
  const round = stage === 'out_for_delivery' && current?.stage === 'out_for_delivery'
    && ![null, RECORD_ZONE].includes(kept[events.indexOf(current)]!.zone) ? roundDelivery(kept[events.indexOf(current)]!.scan, current) : null;
  const signer = stage === 'delivered' && newest.stage === 'delivered' ? signerOf(kept[0]!.scan) : null;
  const leftAt = stage === 'delivered' && newest.stage === 'delivered' ? dhlinkLeftAt(newest.description!) : '';
  const recipient = recipientOf(kept.map(({ scan }) => scan));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: round,
    ...(stage === 'delivered' && newest.stage === 'delivered' && newest.time ? { delivered_at: newest.time } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(leftAt ? { delivery_note: leftAt } : {}),
    ...(partner ? { delivery_carrier: partner.leg.carrier, delivery_tracking_number: partner.number } : {}),
    ...(COUNTRY.test(destination) ? { destination_country: destination } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
