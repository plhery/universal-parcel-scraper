import { DateTime } from 'luxon';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InputRequiredError, InvalidInputError, NoHistoryError, SchemaError, type CarrierError } from '../../core/errors/index.js';
import { roundCourierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { countryTimeZone, firstOccurrence } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import type { ClassifiedStatus } from '../../core/status/index.js';
import { isRecord } from '../../core/types.js';
import { argentinaInwardZone } from '../correo-argentino/clock.js';
import { chinaPostHandover, chinaPostReceiverTown, sentAbroad } from './details.js';
import { chinaPostAcceptedAbroad, chinaPostAirline, chinaPostCountry, chinaPostCountryName, chinaPostEnglish, chinaPostKnownLabel, chinaPostLandings, chinaPostPlace, chinaPostReturning, chinaPostStandingLabel, chinaPostStateStatus, chinaPostStatus, chinaPostWholeLabel } from './status.js';

export const PROVIDER = 'China Post';
const SUCCESS = '000000';
const MAX_SCANS = 500;
const MAX_EVENTS = 100;
// Guests receive at most the three newest scans.
const GUEST_SCANS = 3;
// The app's label for an accepted item (state 5).
const ACCEPTED = '已揽收';

/**
 * S10 numbers, ZS, ZC, ZA, PH, XA or NE numbers of eleven digits, and domestic parcel
 * waybills of thirteen digits starting 98. The service asks for phone digits on the last two;
 * the public web preview is separate. Of the S10 numbers another country's code ends, the
 * service holds the items China Post carries, one from abroad within China among them.
 */
export function normalizeChinaPostNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^(?:(?:Z[SCA]|PH|XA|NE)\d{11}|98\d{11})$/.test(number) && !isValidS10TrackingNumber(number)) {
    throw new InvalidInputError(PROVIDER, 'China Post tracks international postal numbers, ZS, ZC, ZA, PH, XA or NE numbers and domestic parcel waybills starting 98');
  }
  return number;
}

export interface ChinaPostReply {
  code: string;
  msg: string;
  info: unknown;
}

/** The service envelope: `{ code, msg, info }`. */
export function chinaPostReply(payload: unknown): ChinaPostReply {
  if (!isRecord(payload) || typeof payload.code !== 'string' || !/^\d{6}$/.test(payload.code)) {
    throw new SchemaError(PROVIDER, 'China Post returned an invalid tracking envelope');
  }
  return { code: payload.code, msg: clean(payload.msg, 200), info: payload.info };
}

/** A non-success answer. None of them says that the shipment does not exist. */
export function chinaPostRefusal(reply: ChinaPostReply): CarrierError {
  if (/签名验证失败/.test(reply.msg)) return new ChallengeError(PROVIDER, 'China Post refused the application signature');
  // The app reads 200001 and 200002 as an expired sign-in ("登陆过期") and
  // sends the user to log in; the login-only trace says "请登录后再查询".
  if (reply.code === '200001' || reply.code === '200002' || /登录|登陆/.test(reply.msg)) {
    return new ChallengeError(PROVIDER, 'China Post asked for a signed-in account');
  }
  // 600001 ("输入有误") answers a trace request the check step did not open,
  // and a wrong phone suffix: neither is a statement about the parcel.
  if (reply.code === '600001') return new IndeterminateError(PROVIDER, 'China Post did not open the trace for this lookup');
  // The app shows the same "no logistics information" toast for unknown,
  // not-yet-scanned and out-of-scope numbers.
  if (/暂无物流信息/.test(reply.msg)) return new NoHistoryError(PROVIDER, 'China Post has no tracking information for this number yet');
  if (/繁忙|稍后/.test(reply.msg)) return new IndeterminateError(PROVIDER, 'China Post tracking is busy');
  return new IndeterminateError(PROVIDER, 'China Post returned an unexpected tracking answer');
}

/**
 * The check step, mirroring the app: 2 asks for the last four digits of a
 * contact phone, 3 means no information, anything else opens the trace.
 */
export function checkChinaPostGate(payload: unknown): void {
  const reply = chinaPostReply(payload);
  if (reply.code !== SUCCESS) throw chinaPostRefusal(reply);
  if (typeof reply.info !== 'number' || !Number.isInteger(reply.info)) {
    throw new SchemaError(PROVIDER, 'China Post returned an invalid check answer');
  }
  if (reply.info === 2) {
    throw new InputRequiredError(PROVIDER, 'recipient verification', 'China Post asks for the last four digits of a contact phone number');
  }
  if (reply.info === 3) throw new NoHistoryError(PROVIDER, 'China Post has no tracking information for this number yet');
}

// Contact and signature prose, which is no status: courier names and phones, signers, hotlines.
const CONTACT = /电话|手机|致电|联系|快递员|投递员|揽投员|揽收员|派送员|派件员|收派员|配送员|司机|签收|签字|收件人|寄件人|收货人|本人|代收|姓名|热线|\d{5,}|\d{3,4}-\d{3,}/;
// Bracketed offices, workshops, exchanges, airports and the cities and
// counties of flight legs end with one of these. 区 is left out: it also ends
// residential compounds (小区). A bare 州 or 省 can end a given name, so only
// an autonomous prefecture's full name counts.
const OFFICE = /(?:局|部|中心|枢纽|站|所|处|公司|仓|港|场|口岸|海关|网点|营业厅|厅|机场|航空|车间|市|县|自治州)$/;

function statusText(value: string): boolean {
  if (!value || CONTACT.test(value) || /[【】]/.test(value.replace(/【[^【】]*】/g, ''))) return false;
  return [...value.matchAll(/【([^【】]*)】/g)].every(([, inner]) => OFFICE.test(inner!) || chinaPostCountry(inner!) !== undefined);
}

/**
 * The status a scan's text opens with, its first clause when it names only offices or
 * countries; otherwise the scan's state label. A country alone in front ("波兰，到达口岸") is
 * where the scan was made, so the clause behind it is the status, and a text the label table
 * holds whole keeps its second clause. A clause the table holds says what it waits for, even of the recipient. A text that names a courier, a signer or a hotline is
 * kept whole beside it, as the event's `original_description`.
 */
export function chinaPostDescription(operation: unknown, state: unknown): string {
  const text = clean(operation, 500);
  if (chinaPostWholeLabel(text)) return text;
  const [opening, next] = text.split(/[，,。;；！!？?:：]/, 2).map((clause) => clause.trim().slice(0, 120));
  const first = next && chinaPostCountry(opening!) && statusText(next) ? next : opening!;
  if (statusText(first) || chinaPostKnownLabel(first)) return first;
  // State labels are short enumerated words ("已签收"), never contact prose.
  const label = clean(state, 40);
  return /^[\u4e00-\u9fff]{1,16}$/.test(label) && !/电话|手机|联系|姓名|员/.test(label) ? label : '';
}

function wallClock(value: unknown): string | undefined {
  const raw = clean(value, 32);
  const parsed = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? DateTime.fromFormat(raw, 'yyyy-MM-dd HH:mm:ss', { zone: 'UTC' }) : null;
  // UTC only validates the calendar; the service supplies no offset.
  return parsed?.isValid ? parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") : undefined;
}

const CHINA_ZONE = 'Asia/Shanghai';

/** A scan's wall clock and its instant on China's clock, on which China Post dates its own scans. */
export function chinaClock(local: string): Pick<CarrierEvent, 'local_time' | 'time' | 'time_zone' | 'time_zone_basis'> {
  return { local_time: local, ...zoned(local, CHINA_ZONE), time_zone_basis: 'carrier' };
}

function zoned(local: string, zone: string): { time: string; time_zone: string } {
  return { time: firstOccurrence(DateTime.fromISO(local, { zone })).toISO({ suppressMilliseconds: true })!, time_zone: zone };
}

/** The clock of a scan the post of a country abroad made, or its wall clock alone where that country keeps several. */
function clockAbroad(local: string, country: string): Pick<CarrierEvent, 'local_time' | 'time' | 'time_zone' | 'time_zone_basis'> {
  const zone = countryTimeZone(country);
  return { local_time: local, ...(zone ? { ...zoned(local, zone), time_zone_basis: 'place' as const } : {}) };
}

// The destination post's scans the app copies on that post's wall clock, to the
// minute of the post's or UPU's own: arrival in the country (516), at its processing centre (459),
// the import office of exchange's hold (485, a minute after that arrival),
// presentation to import customs (486), customs' hold (493), taxes or duties to pay (562) and release (487),
// departure from the processing centre (460), arrival at the delivery office
// (461), out for delivery (462), delivery (463), a failed delivery attempt
// (542), arrival at and departure from a transit office (488, 489), an item kept at the delivery
// office (490), arrival at a pickup point (491) and the handover to the carrier that flies the item on (538).
const DESTINATION_CLOCK = new Set(['516', '459', '460', '461', '462', '463', '485', '486', '487', '488', '489', '490', '491', '493', '538', '542', '562']);

// Those of them another country's office can write too: a transit office's (488, 489) and the handover to the carrier
// that flies the item on (538). The others are the destination post's even under a scan that names no office.
const ALSO_IN_TRANSIT = new Set(['488', '489', '538']);

/** The clock of the destination post's record, where it is not the destination's own: La Poste's in Réunion is on Paris's. */
export function inwardZone(destination: string | undefined, wall: string): string | null {
  return destination === 'AR' ? argentinaInwardZone(wall) : destination === 'RE' ? 'Europe/Paris' : null;
}

/** The item handed back to its sender (您的邮件已代签收…成功退回至寄件人). */
const RETURNED_TO_SENDER = '711';

function scanTime(value: unknown): string {
  const time = wallClock(value);
  if (!time) throw new SchemaError(PROVIDER, 'China Post returned an invalid scan time');
  return time;
}

function scanLocation(value: unknown): string | undefined {
  return clean(value, 100) || undefined;
}

/**
 * Whether one of the destination's own offices made the scan: its code is the
 * country's ("BR") or a UPU office of exchange code that starts with it
 * ("COBOGC"), or its office is named after the country, France for Réunion too. Airline handovers use
 * codes too ("CF", "HKG"), so no other code counts. A scan that names no office is the
 * destination's by its operation, such as the arrival at its processing centre, which the
 * app lists again under the office later.
 */
function atDestination(scan: Record<string, unknown>, destination: string | undefined): boolean {
  const office = clean(scan.orgName, 100);
  if (!destination || chinaPostAirline(office)) return false;
  if (!office && !cleanScalar(scan.orgCode, 8)) {
    const operation = cleanScalar(scan.operationCode, 16);
    return DESTINATION_CLOCK.has(operation) && !ALSO_IN_TRANSIT.has(operation);
  }
  return officeOf(scan, destination) || (destination === 'RE' && chinaPostCountry(office) === 'FR');
}

/** Whether a record's office is a country's: by the country's code, an office of exchange code that starts with it, or its name. */
function officeOf(record: Record<string, unknown>, country: string): boolean {
  const code = cleanScalar(record.orgCode, 8).toUpperCase();
  return code === country || (/^[A-Z]{5}[A-Z0-9]$/.test(code) && code.startsWith(country))
    || chinaPostCountry(clean(record.orgName, 100)) === country;
}

/**
 * The country of the post that issued an item from abroad, by the code its number ends with. The app copies that post's
 * acceptance, collection (464) and departure from its office of exchange (494) on that post's own wall clock, to the minute.
 */
function issuedIn(number: string): string | undefined {
  return /^[A-Z]{2}\d{9}(?!CN$)([A-Z]{2})$/.exec(number)?.[1];
}

/**
 * A scan's office, or the destination country when one of the destination's
 * offices names itself only by code (orgName ""). A country shows in English.
 */
function placeOfScan(scan: Record<string, unknown>, country: string | undefined): string | undefined {
  const office = clean(scan.orgName, 100);
  const place = chinaPostAirline(office) ? undefined : scanLocation(office) ?? country;
  return place && chinaPostPlace(place);
}

interface Scan {
  event: CarrierEvent;
  text: string;
  code: string;
  status: ClassifiedStatus | undefined;
  /** Scanned by one of the destination's own offices. */
  atDestination: boolean;
}

// Inbound processing at the destination: arrival at (459) and departure from
// (460) its processing centre, departure from a transit office (489) and
// arrival at the delivery office (461). Its post can upload these after
// delivering the item.
const LATE_UPLOADS = new Set(['459', '460', '461', '489']);

/**
 * The scan that sets the current status: the newest, unless a delivery is
 * followed only by inbound processing scans of the destination's own offices, or
 * by the arrival at their pickup point no later than the delivery: a post can
 * upload the collection and the arrival with one clock, the arrival last.
 * Any other scan counts as newer: a state label is coarser than its scan (an
 * attempt can read 运送中), and export customs there starts a way back.
 */
function currentScan(scans: readonly Scan[]): Scan {
  const delivered = scans.findIndex(({ status }) => status?.stage === 'delivered');
  const at = scans[delivered]?.event.local_time ?? '';
  const late = delivered > 0 && scans.slice(0, delivered).every(({ code, status, event, atDestination }) => atDestination
    && (LATE_UPLOADS.has(code) || (status?.stage === 'ready_for_pickup' && Boolean(event.local_time) && event.local_time! <= at)));
  return scans[late ? delivered : 0]!;
}

/** The whole history's scan count, when the reply states one. */
function scanCount(value: unknown): number | undefined {
  const count = cleanScalar(value, 12);
  return /^\d+$/.test(count) ? Number(count) : undefined;
}

/**
 * The acceptance the collector record dates, for a history whose older scans
 * guests do not receive. Only its time and office are read.
 */
function acceptanceScan(collector: unknown, oldest: CarrierEvent, issuer: string | undefined): CarrierEvent | undefined {
  if (!isRecord(collector)) return undefined;
  const time = wallClock(collector.opTime);
  // Acceptance precedes every later scan; an equal or later clock is not one.
  if (!time || !oldest.local_time || time >= oldest.local_time) return undefined;
  // The post abroad that issued the number took the item in, on its country's clock.
  if (issuer && officeOf(collector, issuer)) {
    return { ...clockAbroad(time, issuer), description: chinaPostEnglish(ACCEPTED)!, location: chinaPostCountryName(issuer), stage: 'accepted', stage_source: 'carrier_map' };
  }
  const office = scanLocation(collector.orgName);
  // An item from abroad names the country that accepted it, on that country's clock.
  const country = office ? chinaPostCountry(office) : undefined;
  const abroad = country !== undefined && country !== 'CN';
  const location = office && abroad ? chinaPostPlace(office) : office;
  return { ...(abroad ? clockAbroad(time, country) : chinaClock(time)), description: chinaPostEnglish(ACCEPTED)!, ...(location ? { location } : {}), stage: 'accepted', stage_source: 'carrier_map' };
}

/**
 * Project the trace answer: each scan's time, code, text, state label, office
 * and office code, the collector's time and office, the scan count, the
 * product, the destination country label, the recipient's town, and the
 * courier of the round, who took the parcel or where it waits as the scans'
 * texts name them.
 */
export function parseChinaPostTraces(payload: unknown, raw: string): CarrierResult {
  const number = normalizeChinaPostNumber(raw);
  const reply = chinaPostReply(payload);
  if (reply.code !== SUCCESS) throw chinaPostRefusal(reply);
  const mail = isRecord(reply.info) ? reply.info.mail : undefined;
  // Like the app, a null info and a null, blank or empty mail record mean no
  // logistics information. The service writes null fields out, so a missing
  // key stays a malformed reply.
  if (reply.info === null || mail === null || mail === '' || (isRecord(mail) && !Object.keys(mail).length)) {
    throw new NoHistoryError(PROVIDER, 'China Post has no tracking information for this number yet');
  }
  if (!isRecord(mail)) throw new SchemaError(PROVIDER, 'China Post returned no mail record');
  if (clean(mail.mailNo, 40).toUpperCase() !== number) throw new SchemaError(PROVIDER, 'China Post returned a different shipment');
  if (!Array.isArray(mail.mailInfos) || mail.mailInfos.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'China Post returned an invalid scan list');
  const scans: readonly unknown[] = mail.mailInfos;
  // The check step stops a number China Post holds nothing for ("no information"), so the item's own
  // record reached past it, without a scan yet, is one China Post lists.
  if (!scans.length) throw new NoHistoryError(PROVIDER, 'China Post returned no scans for this number', { reason: 'listed' });

  const country = clean(mail.receiverCountryName, 80);
  const destination = country ? chinaPostCountry(country) : undefined;
  const issuer = issuedIn(number);
  const kept: Scan[] = [];
  const seen = new Set<string>();
  let town: string | undefined;
  const landings = chinaPostLandings(scans.map((scan) => ({
    wording: isRecord(scan) ? chinaPostDescription(scan.operation, scan.stateDesc) : '',
    wall: isRecord(scan) ? Date.parse(`${wallClock(scan.time)}Z`) : Number.NaN,
  })), destination);
  const returnedAt = scans.findIndex((scan) => isRecord(scan) && cleanScalar(scan.operationCode, 16) === RETURNED_TO_SENDER);
  // Scans arrive oldest first. Reversal keeps the service's order: Chinese
  // and foreign wall clocks cannot be compared to sort them.
  for (const [newerScans, scan] of [...scans].reverse().entries()) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, 'China Post returned an invalid scan');
    const code = cleanScalar(scan.operationCode, 16);
    const text = clean(scan.operation, 1000);
    const state = chinaPostStandingLabel(clean(scan.stateDesc, 40), text);
    const description = chinaPostDescription(scan.operation, state);
    if (!description) throw new SchemaError(PROVIDER, 'China Post returned a scan without a readable status');
    const local = atDestination(scan, destination);
    // The request for its taxes (562) and the item kept at the delivery office (490) name no office, and a row stored
    // before their clock was the destination's shows none.
    const unplaced = (code === '562' || code === '490') && !clean(scan.orgName, 100) && !cleanScalar(scan.orgCode, 8);
    const sender = !local && Boolean(issuer) && officeOf(scan, issuer!);
    const location = placeOfScan(scan, local && !unplaced ? country : sender ? chinaPostCountryName(issuer!) : undefined);
    const coded = chinaPostStatus(code, state);
    // A delivery logged after the item went back to its sender, as at an office in China for an item bound abroad,
    // is that return delivered, not the item reaching its addressee.
    const status = coded?.stage === 'delivered' && returnedAt >= 0 && scans.length - 1 - newerScans > returnedAt
      ? chinaPostStatus(RETURNED_TO_SENDER, '') : coded;
    // The destination post's own scan keeps its wall clock alone, for its place to date, unless that post keeps another
    // clock. The scan of the post abroad that issued the number is on its country's.
    const time = scanTime(scan.time);
    const landing = landings.get(scans.length - 1 - newerScans);
    const inward = inwardZone(destination, time);
    const accepted = chinaPostAcceptedAbroad(description);
    const clock = accepted ? clockAbroad(time, accepted) : local && DESTINATION_CLOCK.has(code) ? { local_time: time, ...(inward ? { ...zoned(time, inward), time_zone_basis: 'carrier' as const } : {}) }
      : sender ? clockAbroad(time, issuer!) : landing ? { local_time: time, ...zoned(time, landing), time_zone_basis: 'destination' as const } : chinaClock(time);
    // The label shows in English where one is known; the code and state label stage it.
    town ??= chinaPostReceiverTown(clean(scan.arrivalCity, 100), destination);
    const event: CarrierEvent = { ...clock, description: chinaPostEnglish(description) ?? description, ...(CONTACT.test(text) ? { original_description: text } : {}), ...(location ? { location } : {}),
      ...(code ? { provider_code: code } : {}), ...(status ? { stage: status.stage, stage_source: 'carrier_map' } : {}),
      ...(chinaPostReturning(code, state) ? { return_state: 'under_way' as const } : {}) };
    const identity = JSON.stringify(event);
    if (seen.has(identity)) continue;
    seen.add(identity);
    kept.push({ event, text, code, status, atDestination: local });
  }

  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const establishing = currentScan(kept);
  const current = establishing.status ?? chinaPostStateStatus(clean(mail.stateDesc, 40));
  // Guests receive only the newest scans and the count covers the whole
  // history. Without a usable count, a full guest window may hide older scans.
  const count = scanCount(mail.mailInfoCount);
  const hidden = count === undefined ? scans.length >= GUEST_SCANS : count > scans.length;
  const acceptance = count !== undefined && count > scans.length ? acceptanceScan(mail.collector, events.at(-1)!, issuer) : undefined;
  const newest = events.slice(0, acceptance ? MAX_EVENTS - 1 : MAX_EVENTS);
  const truncated = hidden || newest.length < events.length;
  const service = clean(mail.productName, 80);
  return {
    status: current?.status ?? 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: establishing.event.description,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time,
    ...(destination ? { destination_country: destination } : country ? { destination_country_name: country } : {}),
    ...(town ? { receiver_address: town } : {}),
    ...chinaPostHandover(current?.stage, kept.slice(kept.indexOf(establishing)).map(({ event, text }) => ({ ...event, text }))),
    ...(returnedAt < 0 && !sentAbroad(number) ? roundCourierFields(events) : {}),
    ...(service ? { service_name: service } : {}),
    ...(truncated ? { history_truncated: true } : {}),
    events: acceptance ? [...newest, acceptance] : newest,
  };
}
