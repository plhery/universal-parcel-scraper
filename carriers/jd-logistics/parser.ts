import { namedPartner } from '../../core/catalog/partners.js';
import { returnedTrackingNumber } from '../../core/detection/returned.js';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import { roundCourierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus } from '../../core/status/index.js';
import { countryCode, countryTimeZone, EXPLICIT_OFFSET_PATTERN, explicitOffsetTime, firstOccurrence, type ParsedTime } from '../../core/time/index.js';
import { countryZones, usStateTimeZone } from '../../core/time/zones.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { jdBoxWaybill } from './number.js';
import { jdLogisticsStatus } from './status.js';
import { partnerNumber, scanWording, withoutPartnerNumber } from './wording.js';

const PROVIDER = 'JD Logistics';

const ENGLISH_REGIONS = new Intl.DisplayNames(['en'], { type: 'region' });
const SHORT_ENGLISH_REGIONS = new Intl.DisplayNames(['en'], { type: 'region', style: 'short' });
const CHINESE_REGIONS = new Intl.DisplayNames(['zh-Hans'], { type: 'region' });
const NOT_COUNTRIES = new Set(['EU', 'EZ', 'QO', 'UN', 'ZZ']);
// Countries by their Simplified Chinese name, as JD writes `routeCountry`
// ("沙特阿拉伯"), plus the usual short forms.
const COUNTRY_BY_CHINESE_NAME: ReadonlyMap<string, string> = new Map([
  ...Array.from({ length: 26 * 26 }, (_, index) => String.fromCharCode(65 + Math.floor(index / 26), 65 + (index % 26)))
    .filter(code => countryCode(code) === code && !NOT_COUNTRIES.has(code) && !code.startsWith('X'))
    .map(code => [CHINESE_REGIONS.of(code) ?? code, code] as const)
    .filter(([name, code]) => name !== code),
  ['沙特', 'SA'], ['阿联酋', 'AE'], ['印尼', 'ID'], ['澳洲', 'AU'], ['中国大陆', 'CN'], ['中国内地', 'CN'],
  ['香港', 'HK'], ['中国香港', 'HK'], ['澳门', 'MO'], ['中国澳门', 'MO'], ['中国台湾', 'TW'],
]);
// English names of the special administrative regions that `countryCode` reads only in full.
const REGION_BY_SHORT_NAME: ReadonlyMap<string, string> = new Map([['HONG KONG', 'HK'], ['MACAO', 'MO'], ['MACAU', 'MO']]);

// A single-zone region JD's lanes name that core/time's table leaves out: its
// code is also Missouri's. Countries spanning several zones (AU, ID, BR...)
// have none: a country alone cannot tell their clock. In the United States the
// offset JD declares is the site's own, as the delivering carrier's copies of
// the same scans show, so any zone kept there will do.
const LANE_ZONES: Readonly<Record<string, string>> = { MO: 'Asia/Macau' };
const zonesOf = (code: string): readonly string[] => {
  const zone = Object.hasOwn(LANE_ZONES, code) ? LANE_ZONES[code]! : countryTimeZone(code);
  return zone ? [zone] : code === 'US' ? countryZones(code) : [];
};

/**
 * The country a place field names, in Chinese or as `countryCode` reads it;
 * never a two-letter value, which may be a province code.
 */
const namedCountry = (value: string) => COUNTRY_BY_CHINESE_NAME.get(value)
  ?? (value.length > 2 ? countryCode(value) ?? REGION_BY_SHORT_NAME.get(value.toUpperCase()) ?? null : null);

/** A country's ISO code, as JD's warehouses abroad write `routeCountry` ("DE"). */
const codedCountry = (value: string) => (/^[A-Z]{2}$/.test(value) && countryCode(value) === value && !NOT_COUNTRIES.has(value) ? value : null);

/**
 * The countries a scan's place fields name, and the fields as JD wrote them.
 * JD writes the country in Chinese in `routeCountry`, on some scans only, or
 * there as its ISO code, and on international lanes in English in
 * `routeProvinceName`, which elsewhere holds a province. A city field can name
 * a city-state. `named` is the country a name gives, which the location shows.
 */
function placeCountries(node: Record<string, unknown>) {
  const [written, provinceText, cityText] = [clean(node.routeCountry, 100), clean(node.routeProvinceName, 100), clean(node.routeCityName, 200)];
  const named = namedCountry(written);
  const country = named ?? codedCountry(written);
  // A state's code ("IL"), beside the country's or on a clock kept there: "MI" is Milan too.
  const american = country === 'US' || (!written && /^-(?:0[4-9]|10):00$/.test(declaredOffset(node.timeZone) ?? ''));
  const state = american && usStateTimeZone(provinceText) ? provinceText : '';
  return { written, provinceText, cityText, named, country, state, province: state ? 'US' : namedCountry(provinceText), city: namedCountry(cityText) };
}

/**
 * The scan's city and its country in English, whichever field names it, so
 * every scan of a place reads the same. A country field read neither way
 * stays as written, and so does an ISO code, as rows stored before it was read
 * show it. A city that is the country itself stands alone, and one in the
 * United States has its state. JD's own system ("SYSTEM") is no city.
 */
function scanLocation(node: Record<string, unknown>): string {
  const city = clean(node.routeCityName, 200).replace(/^SYSTEM$/, '');
  const { written, named, province, state } = placeCountries(node);
  if (city && state) return [city, state, written].filter(Boolean).join(', ');
  const code = named ?? province;
  const name = code ? ENGLISH_REGIONS.of(code) ?? written : written;
  const same = (value: string | undefined) => value?.toLocaleLowerCase('en-US') === city.toLocaleLowerCase('en-US');
  const cityIsCountry = same(name) || (code !== null && (same(SHORT_ENGLISH_REGIONS.of(code)) || namedCountry(city) === code));
  return [city, cityIsCountry ? '' : name].filter(Boolean).join(', ');
}

// JD declares each scan's zone as a fixed offset: "UTC+3", "UTC+8".
const DECLARED_ZONE = /^(?:UTC|GMT)(?:([+-])(\d{1,2})(?::?(\d{2}))?)?$/i;
const UTC_OFFSET = '+00:00';

/** A declared zone as an ISO offset ("+03:00") within the offsets clocks use; null otherwise. */
function declaredOffset(value: unknown): string | null {
  const zone = DECLARED_ZONE.exec(clean(value, 16));
  if (!zone) return null;
  if (!zone[1]) return UTC_OFFSET;
  const [hours, minutes] = [Number(zone[2]), Number(zone[3] ?? 0)];
  const signed = (zone[1] === '-' ? -1 : 1) * (hours * 60 + minutes);
  if (minutes > 59 || signed > 14 * 60 || signed < -12 * 60) return null;
  return `${zone[1]}${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** The instant two of JD's fields agree on: a scan's epoch milliseconds, read as its wall clock at the offset it declares. */
function declaredInstant(node: Record<string, unknown>, wall: string): ParsedTime | null {
  const offset = declaredOffset(node.timeZone);
  const epoch = node.operationTimestamp;
  if (!offset || typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch <= 0) return null;
  const instant = explicitOffsetTime(`${wall}${offset}`);
  return instant && Math.floor(epoch / 1000) === Math.floor(instant.timestamp / 1000) ? instant : null;
}

/**
 * A scan's declared instant, when its place allows it. Every country its place
 * fields name must have a zone known here (`zonesOf`), and one of them that
 * offset at that wall clock, neither skipped nor repeated there. Another
 * country spanning several zones, one not known here, a country field read
 * neither way, or a place naming no country read here keeps the clock local.
 * A scan declared in UTC tells its instant in whichever country it was made: JD's
 * distribution centres in Germany file some of theirs so, beside scans on the local clock.
 * Only a scan with no place at all is dated on the two fields alone.
 */
function scanInstant(node: Record<string, unknown>, wall: string): ParsedTime | null {
  const instant = declaredInstant(node, wall);
  if (!instant) return null;
  const { written, provinceText, cityText, country, province, city } = placeCountries(node);
  if (written && !country) return null;
  if (!country && !province && !city && (provinceText || cityText)) return null;
  if (declaredOffset(node.timeZone) === UTC_OFFSET) return instant;
  for (const code of [country, province, city]) {
    if (!code) continue;
    if (!zonesOf(code).some(zone => {
      const local = firstOccurrence(DateTime.fromISO(wall, { zone }));
      return local.isValid && local.toMillis() === instant.timestamp && local.toFormat("yyyy-MM-dd'T'HH:mm:ss") === wall.slice(0, 19)
        && local.getPossibleOffsets().length === 1;
    })) return null;
  }
  return instant;
}

const COLLECTED = 'FMPU';
const CHINA_OFFSET = '+08:00';
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The instant of a collection in China that JD places in another country: it
 * declares China's offset, and the next scan is on China's clock within a day.
 */
function chinaCollection(node: Record<string, unknown>, wall: string, next: unknown): ParsedTime | null {
  if (clean(node.operationCode, 32) !== COLLECTED || !isRecord(next)
    || [node, next].some(scan => declaredOffset(scan.timeZone) !== CHINA_OFFSET)) return null;
  const instant = declaredInstant(node, wall);
  const { province, country } = placeCountries(next);
  const later = declaredInstant(next, clean(next.operatorTime, 64).replace(' ', 'T'));
  return instant && later && (country ?? province ?? 'CN') === 'CN' && later.timestamp - instant.timestamp < DAY_MS ? instant : null;
}

export function normalizeJdNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^[A-Z0-9]{8,35}$/.test(number)) throw new InvalidInputError(PROVIDER, 'JD Logistics requires a waybill number');
  return jdBoxWaybill(number) ?? number;
}

/**
 * JD's own answer that its international feed holds nothing under the number, as for its
 * domestic waybills: no outage, and no proof the parcel does not exist.
 */
const noHistory = () => new IndeterminateError(PROVIDER, 'JD Logistics returned no international history', { reason: 'portal_not_found' });

/** One scan, with its wall clock as JD wrote it and the step it words, without the courier it names. */
interface PieceScan { event: CarrierEvent; wall: string; words: string }

/** One piece's scans as JD lists them, newest first. */
function pieceScans(nodes: readonly unknown[], partners: Set<string>): PieceScan[] {
  const scans = nodes.flatMap((node, index) => {
    if (!isRecord(node)) throw new SchemaError(PROVIDER);
    // The partner's number is the hand-off's, not the wording's.
    const text = clean(node.operatorDesc, 1000);
    const description = withoutPartnerNumber(text), words = scanWording(text);
    const clock = clean(node.operatorTime, 64);
    if (!text || !clock) throw new SchemaError(PROVIDER, 'JD Logistics returned an incomplete scan');
    const partner = partnerNumber(text);
    if (partner) partners.add(partner);
    if (!description) return [];
    if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})?$/.test(clock)) {
      throw new SchemaError(PROVIDER, 'JD Logistics returned an invalid scan clock');
    }
    const offset = /[+-](\d{2}):?(\d{2})$/.exec(clock);
    if (offset && (Number(offset[1]) > 14 || Number(offset[2]) > 59
      || (Number(offset[1]) === 14 && Number(offset[2]) !== 0))) {
      throw new SchemaError(PROVIDER, 'JD Logistics returned an invalid scan offset');
    }
    const iso = clock.replace(' ', 'T');
    const wall = DateTime.fromISO(iso, { zone: 'UTC' });
    if (!wall.isValid) throw new SchemaError(PROVIDER, 'JD Logistics returned an invalid scan clock');
    const dated = EXPLICIT_OFFSET_PATTERN.test(iso) ? explicitOffsetTime(iso) : scanInstant(node, iso);
    const collected = dated ? null : chinaCollection(node, iso, nodes[index - 1]);
    const instant = dated ?? collected;
    const location = collected ? '' : scanLocation(node);
    const code = clean(node.operationCode, 32);
    const mapped = jdLogisticsStatus(code, words);
    const classification = classifyWording(words);
    const local = wall.toFormat("yyyy-MM-dd'T'HH:mm:ss");
    const event: CarrierEvent = { description, ...(instant ? { time: instant.iso } : { local_time: local }),
      ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(mapped ? { stage: mapped.stage, stage_source: 'carrier_map' }
        : classification.source !== 'none' ? { stage: classification.stage, stage_source: classification.source } : {}) };
    return [{ event, wall: local, words }];
  });
  if (!scans.length) throw new SchemaError(PROVIDER, 'JD Logistics returned an incomplete scan');
  // JD lists the newest first. Only a fully dated history is ordered by instant, ties kept.
  if (scans.every(scan => scan.event.time)) scans.sort((a, b) => Date.parse(b.event.time!) - Date.parse(a.event.time!));
  return scans;
}

/**
 * The international website returns one parent reference with its constituent waybills, one per
 * piece, and counts them.
 */
export function parseJdLogistics(payload: unknown, raw: string): CarrierResult {
  const number = normalizeJdNumber(raw);
  if (!isRecord(payload) || payload.code !== 1 || !Array.isArray(payload.data) || payload.data.length > 100) {
    throw new SchemaError(PROVIDER, 'JD Logistics returned an invalid tracking response');
  }
  if (!payload.data.length) throw noHistory();
  if (payload.data.length !== 1 || !isRecord(payload.data[0])
    || returnedTrackingNumber(payload.data[0].waybillNo) !== number) {
    throw new SchemaError(PROVIDER, 'JD Logistics returned a different or ambiguous shipment');
  }
  const item = payload.data[0];
  if (item.waybillNum === 0) throw noHistory();
  const pieces = item.wayBillTrackItemDtoList;
  if (!Array.isArray(pieces) || !pieces.length || pieces.length > 50
    || (item.waybillNum === undefined ? pieces.length !== 1 : item.waybillNum !== pieces.length)
    || !pieces.every(isRecord)) {
    throw new SchemaError(PROVIDER, 'JD Logistics returned missing or multiple waybills');
  }
  for (const piece of pieces) {
    if (!clean(piece.waybillNo, 64) || !Array.isArray(piece.trackNodeList) || piece.trackNodeList.length > 1000) {
      throw new SchemaError(PROVIDER, 'JD Logistics returned an invalid waybill history');
    }
  }
  if (new Set(pieces.map(piece => clean(piece.waybillNo, 64))).size !== pieces.length) {
    throw new SchemaError(PROVIDER, 'JD Logistics returned missing or multiple waybills');
  }
  const lists = pieces.map(piece => piece.trackNodeList as unknown[]);
  if (lists.every(list => !list.length)) throw noHistory();
  // The pieces of one parcel travel together, each scanned on its own, seconds or minutes apart.
  // Pieces at different steps have no one progress, and choosing one could show another piece's.
  const diverged = () => new IndeterminateError(PROVIDER, 'JD Logistics returned pieces at different steps');
  if (lists.some(list => !list.length)) throw diverged();
  const partners = new Set<string>();
  const histories = lists.map(list => pieceScans(list, partners));
  const step = ({ event, words }: PieceScan) => JSON.stringify({ ...event, description: words, time: undefined, local_time: undefined });
  const newest = step(histories[0]![0]!);
  if (histories.some(history => step(history[0]!) !== newest)) throw diverged();
  // The longest history gives the order. Another piece's own scans join it before the first scan
  // whose wall clock is not later, and a fully dated history is ordered by instant anyway.
  const [base, ...rest] = [...histories].sort((a, b) => b.length - a.length);
  const merged = [...base!];
  const keys = new Set(merged.map(scan => JSON.stringify(scan.event)));
  for (const scan of rest.flat()) {
    const key = JSON.stringify(scan.event);
    if (keys.has(key)) continue;
    keys.add(key);
    const at = merged.findIndex(other => other.wall <= scan.wall);
    merged.splice(at < 0 ? merged.length : at, 0, scan);
  }
  const events = merged.map(scan => scan.event);
  if (events.every(event => event.time)) events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  const seen = new Set<string>();
  const unique = events.filter(event => {
    const key = JSON.stringify(event);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  }).slice(0, 100);
  const latest = unique[0]!;
  const words = scanWording(latest.description!);
  const coded = jdLogisticsStatus(latest.provider_code, words);
  const classified = classifyWording(words);
  const receiver = clean(item.receiverName, 120);
  const destination = codedCountry(clean(item.consigneeNationNo, 8).toUpperCase());
  // The last-mile partner's number, when JD gives one other than its own, and that partner by the name and the site JD
  // writes on the piece.
  const partnerNo = partners.size === 1 && !partners.has(number) ? [...partners][0]! : '';
  const supplier = pieces.find(piece => clean(piece.supplierTraceName, 80));
  const partner = partnerNo && supplier
    ? namedPartner('jd-logistics', clean(supplier.supplierTraceName, 80), clean(supplier.companyWebsite, 200), partnerNo, destination ?? '') : undefined;
  return { status: coded?.status ?? (classified.source !== 'none' ? languageStageStatus(classified.stage) : 'unknown'),
    ...(latest.stage ? { current_stage: latest.stage, current_stage_source: latest.stage_source } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...roundCourierFields(unique),
    ...(destination ? { destination_country: destination } : {}),
    ...(partner ? { delivery_carrier: partner } : {}),
    ...(partnerNo ? { delivery_tracking_number: partnerNo } : {}), events: unique };
}
