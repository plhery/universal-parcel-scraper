import { DateTime } from 'luxon';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { USPS_ROUTING_BARCODE, uspsPackageIdentifier } from '../../core/detection/usps.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { countryCode, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { withoutOwnPlace } from '../../providers/shared/result.js';
import { HUAHAN_ZONE, huahanBeijingArrival, huahanClearanceStart, huahanDayAlone, huahanLandmarkRelay, huahanPartnerZone, huahanRelayZones, landmarkManifest, landmarkRomanianArrival } from './clock.js';
import { huahanNotice, huahanStage } from './status.js';

export const PROVIDER = 'HuaHan Logistics';

export function normalizeHuahanNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!/^HHW[A-Z]{2}\d{10}YQ$/.test(number)) throw new InvalidInputError(PROVIDER, 'HuaHan requires its complete waybill number');
  return number;
}

function text(row: Record<string, unknown>, key: string, max = 500): string {
  const value = row[key];
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > max) throw new SchemaError(PROVIDER, 'HuaHan returned an invalid tracking field');
  return clean(value, max);
}

/** A partner field: anything but a string is left out rather than failing the lookup. */
function partnerText(row: Record<string, unknown>, key: string): string {
  return typeof row[key] === 'string' ? clean(row[key], 80) : '';
}

/**
 * The destination carrier and its number from `Local_Carrier` and
 * `Local_Number`. The number can end in a suffix after an underscore
 * ("…_D104") that the partner's own number lacks. The carrier is named only
 * when the catalog knows it and its rules fit the number; a USPS routing
 * barcode gives its package identifier.
 */
function handoff(row: Record<string, unknown>, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const compact = normalizeTrackingNumber(partnerText(row, 'Local_Number').split('_')[0]!).toUpperCase();
  const reference = USPS_ROUTING_BARCODE.test(compact) ? uspsPackageIdentifier(compact) ?? '' : compact;
  if (!/^[A-Z0-9]{4,40}$/.test(reference) || reference === number) return {};
  const partner = carrierIdFromPartner(partnerText(row, 'Local_Carrier'));
  const named = partner && partner !== 'huahan' && (detectCarrierMatch(reference).candidates as string[]).includes(partner);
  return { ...(named ? { delivery_carrier: partner } : {}), delivery_tracking_number: reference };
}

// A row giving the number the parcel was transferred under ("转单:" and the number).
const TRANSFER = /^转单[:：]\s*([A-Z0-9]{8,40})$/i;

/**
 * The carrier and number of a transfer row, when no carrier `handoff` named: a number that a
 * carrier's own rules claim whole at high confidence, such as UPS's `1Z` numbers on the US line.
 */
function transferHandoff(scans: readonly { description: string }[], number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const reference = scans.map((scan) => TRANSFER.exec(scan.description)?.[1]?.toUpperCase()).find(Boolean);
  if (!reference || reference === number) return {};
  const match = detectCarrierMatch(reference);
  return match.confidence === 'high' && match.carrier !== 'unknown' && match.carrier !== 'huahan'
    ? { delivery_carrier: match.carrier, delivery_tracking_number: reference } : {};
}

// Geniki Taxydromiki's steps in Greece and Cyprus as HuaHan words them, for a parcel whose partner field names no carrier.
const GENIKI_STEP = /^(?:In Transit, Departure from (?:Service Point|hub)|At Post Office, Arrival at pick up point)$/i;

function handedTo(row: Record<string, unknown>, scans: readonly { description: string }[], number: string) {
  const local = handoff(row, number);
  if (local.delivery_carrier) return local;
  const reference = local.delivery_tracking_number;
  const geniki = reference !== undefined && scans.some((scan) => GENIKI_STEP.test(scan.description))
    && (detectCarrierMatch(reference).candidates as string[]).includes('geniki-taxydromiki');
  return geniki ? { ...local, delivery_carrier: 'geniki-taxydromiki' } : { ...local, ...transferHandoff(scans, number) };
}

function clock(value: string): string {
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
    const parsed = DateTime.fromFormat(value, 'yyyy-MM-dd HH:mm:ss', { zone: 'UTC' });
    if (parsed.isValid && parsed.toFormat('yyyy-MM-dd HH:mm:ss') === value) return value.replace(' ', 'T');
  }
  throw new SchemaError(PROVIDER, 'HuaHan returned an invalid scan clock');
}

interface Scan { local_time: string; description: string; code: string; location: string }

/** The country that ends one of DHL Express's places ("CITY - COUNTRY"), or undefined for any other place. */
function dhlPlaceCountry(location: string): string | undefined {
  const name = / - ([A-Z][A-Z .]+)$/.exec(location)?.[1];
  return name ? countryCode(name.trim()) ?? undefined : undefined;
}

/**
 * The parcel's own scans. A partner's ten digits can be a DHL Express waybill too, whose shipment HuaHan then relays
 * among the parcel's: DHL records and collects it in a country the parcel never reached, and none of its rows is in the
 * destination country.
 */
function withoutNamesake(scans: Scan[], reference: string | undefined, destination: string | undefined): Scan[] {
  if (!destination || !reference || !/^\d{10}$/.test(reference)) return scans;
  const express = scans.filter((scan) => dhlPlaceCountry(scan.location));
  const first = express.at(-1);
  if (!first || !/^shipment (?:information received|picked up)$/i.test(first.description)) return scans;
  const reached = new Set(['CN', 'HK', 'MO', destination, ...scans.slice(scans.indexOf(first) + 1).map((scan) => countryCode(scan.location))]);
  if (reached.has(dhlPlaceCountry(first.location)!) || express.some((scan) => dhlPlaceCountry(scan.location) === destination)) return scans;
  return scans.filter((scan) => !express.includes(scan));
}

/** The codes of the destination carrier's scans, relayed after the hand-off. */
const PARTNER_CODES = new Set(['IA', 'CB', 'PB', 'CC']);

/**
 * A destination carrier's scan can be listed twice: in that carrier's words at
 * its place, and in HuaHan's generic words ("Delivered, Parcel was delivered
 * successfully") with no place, at the same minute under the same code. The
 * placed line stays and takes the code when it was relayed without one. One to
 * one: a generic line two placed lines could be, or a placed line two generic
 * lines could be, stays apart.
 */
function withoutGenericCopies(scans: Scan[]): Scan[] {
  const twins = (generic: Scan) => scans.filter((scan) => scan.location && scan.local_time === generic.local_time
    && (!scan.code || scan.code === generic.code));
  const candidates = new Map(scans.filter((scan) => !scan.location && PARTNER_CODES.has(scan.code))
    .map((generic) => [generic, twins(generic)] as const));
  const claims = new Map<Scan, number>();
  for (const placed of candidates.values()) for (const scan of placed) claims.set(scan, (claims.get(scan) ?? 0) + 1);
  const coded = new Map<Scan, string>();
  for (const [generic, placed] of candidates) {
    if (placed.length === 1 && claims.get(placed[0]!) === 1) coded.set(placed[0]!, generic.code);
  }
  return scans.flatMap((scan) => {
    const placed = candidates.get(scan);
    if (placed?.length === 1 && coded.has(placed[0]!)) return [];
    return coded.has(scan) ? [{ ...scan, code: coded.get(scan)! }] : [scan];
  });
}

/** HuaHan's import clearance (`QG`, `YG`), which it dates on the airport's clock. */
const IMPORT_CLEARANCE = /^import customs clearance (?:started|completed)$/i;

/**
 * The scans in the order they happened. The reply sorts them by their written digits, and west of China the import
 * clearance, on the airport's clock, has earlier ones than the flight's arrival before it, on Beijing's: listed
 * under the arrival for a day, it belongs over it.
 */
function clearedAfterArrival(scans: Scan[]): Scan[] {
  const arrival = scans.findIndex((scan) => huahanBeijingArrival(scan.description));
  if (arrival < 0) return scans;
  const listedUnder = scans.slice(arrival + 1);
  const clearance = listedUnder.filter((scan) => IMPORT_CLEARANCE.test(scan.description));
  return clearance.length
    ? [...scans.slice(0, arrival), ...clearance, scans[arrival]!, ...listedUnder.filter((scan) => !clearance.includes(scan))]
    : scans;
}

/**
 * A reply with `ask: 0`, from the lookup or from the verification it opens. The hourly cap
 * ("请求次数已达每小时上限") counts the verification sessions one address opens.
 */
export function huahanRefusal(payload: Record<string, unknown>): never {
  const message = text(payload, 'msg');
  if (/验证|驗證|captcha|verification/i.test(message)) throw new ChallengeError(PROVIDER, 'HuaHan refused verification');
  if (/频繁|頻繁|上限|too many|rate limit/i.test(message)) throw new RateLimitedError(PROVIDER);
  if (message === '没有找到记录' && Array.isArray(payload.data) && payload.data.length === 0) throw new NotFoundError(PROVIDER);
  throw new IndeterminateError(PROVIDER, 'HuaHan could not answer this lookup');
}

/** The public form submits one whole waybill; aliases and partner numbers do not bind its reply. */
const SAME_ROUND_MS = 12 * 3_600_000;

export function parseHuahan(payload: unknown, raw: string): CarrierResult {
  const number = normalizeHuahanNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'HuaHan returned an invalid envelope');
  if (payload.ask === 0) huahanRefusal(payload);
  if (payload.ask !== 1 || !Array.isArray(payload.data) || payload.data.length !== 1 || !isRecord(payload.data[0])) {
    throw new SchemaError(PROVIDER, 'HuaHan returned no unique tracking result');
  }
  const row = payload.data[0];
  if (text(row, 'Code', 64).toUpperCase() !== number) throw new SchemaError(PROVIDER, 'HuaHan returned another waybill');
  if (text(row, 'Error_code', 32) !== '0000') throw new IndeterminateError(PROVIDER, 'HuaHan did not confirm its tracking result');
  if (!Array.isArray(row.Detail) || row.Detail.length > 500) throw new SchemaError(PROVIDER, 'HuaHan returned an invalid history');
  if (!row.Detail.length) throw new NoHistoryError(PROVIDER);
  const listed: Scan[] = row.Detail.map((scan: unknown) => {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, 'HuaHan returned an invalid scan');
    const description = text(scan, 'Comment');
    if (!description) throw new SchemaError(PROVIDER, 'HuaHan returned an empty scan');
    return { local_time: clock(text(scan, 'Occur_date', 32)), description, code: text(scan, 'Status', 32), location: text(scan, 'track_area', 200) };
  });
  const country = countryCode(partnerText(row, 'Country_code')) ?? undefined;
  const partner = handedTo(row, listed, number);
  const scans = withoutNamesake(listed, partner.delivery_tracking_number, country);
  if (!scans.length) throw new NoHistoryError(PROVIDER);
  const landmark = huahanLandmarkRelay(scans);
  const events: CarrierEvent[] = clearedAfterArrival(withoutGenericCopies(scans)).map(({ local_time, description: written, code, location }) => {
    // USPS's rows repeat their place after their wording ("Arrived at USPS Facility, EXAMPLE CITY IL DISTRIBUTION
    // CENTER" there): the wording reads as USPS's own, its place left to the location, whose clock it keeps.
    const description = location ? withoutOwnPlace(written, location) : written;
    const staged = huahanStage(code, description);
    // Landmark Global's record of the sender's data names its own office, not a place the parcel has been.
    // "A3" is a code of the line's.
    const place = (landmark && landmarkManifest({ description, code })) || /^[A-Z]\d$/.test(location) ? '' : location;
    return { local_time: huahanDayAlone(description, local_time), description, ...(code ? { provider_code: code } : {}), ...(place ? { location: place } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
  });
  // Oldest first: a notice keeps the stage of the scan before it, and an acceptance after the hand-off to
  // the destination carrier (JY), such as the post's posting of the parcel a partner handed it, is a
  // hand-over on the way.
  // A missed delivery told again the same day with no new round between, as DPD details the attempt and the
  // parcel shop it chose, is that attempt: a notice.
  let handed = false;
  let before: Stage | undefined;
  let attemptAt = Number.NaN;
  for (const event of [...events].reverse()) {
    if (huahanNotice(event.provider_code ?? '', event.description!)) {
      Object.assign(event, before ? { stage: before, stage_source: 'none' } : { stage_source: 'none' });
      continue;
    }
    const at = Date.parse(`${event.local_time}Z`);
    if (event.stage === 'failed_attempt' && before === 'failed_attempt' && at - attemptAt <= SAME_ROUND_MS) {
      event.stage_source = 'none';
      continue;
    }
    if (event.stage === 'failed_attempt') attemptAt = at;
    if (event.stage === 'accepted' && handed) Object.assign(event, { stage: 'in_transit', stage_source: 'carrier_map' });
    handed ||= event.provider_code === 'JY';
    if (event.stage) before = event.stage as Stage;
  }
  // The page renders Detail in server order, newest first, which stays but for the import clearance: clocks from different
  // facilities cannot be sorted as instants.
  const newest = events[0]!;
  // A notice leaves the parcel where the scan before it put it.
  const staged = events.find((event) => event.stage && event.stage_source !== 'none');
  const current: ClassifiedWording | null = newest.stage && newest.stage_source !== 'none'
    ? { stage: newest.stage as Stage, source: newest.stage_source as ClassifiedWording['source'] }
    : newest.stage_source === 'none'
      ? (staged ? { stage: staged.stage as Stage, source: staged.stage_source as ClassifiedWording['source'] } : null)
      // The reply's own status can be the other shipment's.
      : scans.length < listed.length ? null : huahanStage('', text(row, 'Status'));
  // The scans after the hand-off to the destination carrier (JY) relay that
  // carrier's own clock: a destination of one zone places them, Landmark
  // Global's relay its own. HuaHan's own scans keep their wall clocks, but for its arrival at the destination
  // airport, on Beijing's, and the start of the import clearance, dated from it.
  const zones = huahanRelayZones(events.map((event) => ({ description: event.description!, code: event.provider_code })), country ?? null);
  const arrivalAt = events.find((event) => huahanBeijingArrival(event.description!))?.local_time;
  const placed = events.map(({ local_time, ...event }, index): CarrierEvent => {
    const started = local_time ? huahanClearanceStart(event.description!, local_time, arrivalAt, countryCode(event.location ?? '') ?? country ?? null) : null;
    if (started) return { local_time, time: started.time, ...event, ...(started.zone ? { time_zone: started.zone, time_zone_basis: 'place' } : {}) };
    const partnerZone = !local_time ? null : huahanBeijingArrival(event.description!) ? HUAHAN_ZONE
      : landmark ? null : huahanPartnerZone(event.description!, event.location);
    if (partnerZone) {
      const time = isoTime(local_time, partnerZone)?.iso;
      return time ? { local_time, time, ...event, time_zone: partnerZone, time_zone_basis: 'carrier' } : { local_time, ...event };
    }
    const zone = zones[index];
    const arrival = landmark && zone && local_time ? landmarkRomanianArrival(event.description!, local_time, country ?? null) : null;
    if (arrival) {
      const time = isoTime(arrival, 'Europe/Bucharest')?.iso;
      return { local_time: arrival, ...(time ? { time } : {}), ...event, time_zone: 'Europe/Bucharest', time_zone_basis: 'carrier' };
    }
    const time = zone ? isoTime(local_time, zone)?.iso : undefined;
    if (!time) return { local_time, ...event };
    return landmark ? { local_time, time, ...event, time_zone: zone!, time_zone_basis: 'carrier' } : { time, ...event };
  });
  const latest = placed[0]!;
  return { status: current ? languageStageStatus(current.stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    ...(newest.provider_code ? { provider_code: newest.provider_code } : {}),
    last_status_text: newest.description!, last_update: latest.time ?? null,
    ...(latest.time ? {} : { last_update_local: newest.local_time! }), expected_delivery: null,
    ...(country ? { destination_country: country } : {}), ...partner,
    events: placed.slice(0, 100), ...(placed.length > 100 ? { history_truncated: true } : {}) };
}
