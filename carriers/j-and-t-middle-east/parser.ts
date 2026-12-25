import { DateTime, FixedOffsetZone } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, InputRequiredError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { firstOccurrence } from '../../core/time/index.js';
import { clean, cleanScalar, textFromHtml } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { alpha3Country } from '../../places/alpha3.js';
import { jAndTReceiver, jAndTRecipient, jAndTShown } from '../j-and-t-au/wording.js';
import { jAndTMiddleEastLabel, jAndTMiddleEastMove, jAndTMiddleEastStage, jAndTStartsReturn } from './status.js';

export const PROVIDER = 'J&T Express Middle East';
// A long history is a few dozen kilobytes.
export const J_AND_T_MIDDLE_EAST_MAX_BYTES = 512 * 1024;
// The waybill the tracking form takes: JTE and twelve digits.
const NUMBER = /^JTE\d{12}$/;
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
/**
 * The zone the lookup is asked for, as the page names its visitor's: the
 * tracker gives every scan's time in it. Saudi Arabia's UTC+3, which has no
 * daylight saving.
 */
export const J_AND_T_MIDDLE_EAST_REQUEST_ZONE = 'GMT+0300';
// The reply's codes the pages read: an unknown waybill, a lookup that wants a solved captcha, and
// phone digits that are not the parcel's.
const UNKNOWN_WAYBILL = 135020020;
const CAPTCHA_REQUIRED = 1350200260;
const DIGITS_REFUSED = 1350200268;
// Missing or invalid request parameters: the lookup no longer takes the request as sent.
const REFUSED_REQUEST = new Set([999001010, 999001030]);
const THROTTLED = /too many|too frequent|frequently|rate limit|请求(?:过于)?频繁|访问(?:过于)?频繁/i;
// Fields that could name the waybill a scan belongs to; the answer names it in `keyword`.
const IDENTITY = ['waybillNo', 'billCode', 'keyword'] as const;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
// J&T's problem parcel, as its trackers name it in English.
const PROBLEM_PARCEL: ReadonlySet<string> = new Set(['Abnormal Parcel', 'Unusual package'].map(normalizeStatusWording));
// The reason a problem parcel's sentence gives in brackets, with a remark that is mostly empty after it: "abnormal
// reason is [No answer]-[]"; and the new delivery it opens with: "Scheduled to [2026-01-31 09:00-12:00，", whose hours
// the tracker turns into the zone the request names, as it does the scan times.
const SENTENCE_REASON = /\breason is \[([^\]]{1,200})\](?:\s*-\s*\[([^\]]{1,200})\])?/iu;
const SCHEDULED = /^\W*Scheduled to \[(\d{4}-\d{2}-\d{2})\b(?: (\d{2}:\d{2})-(\d{2}:\d{2}))?/iu;
// Why an order was cancelled, which the reply gives in Chinese alone, in `remark4`; other rows have a code or a means of transport there.
const CANCELLED: ReadonlyMap<string, string> = new Map([['客户取消订单', 'customer cancelled the order']]);
// The countries J&T writes by a code of its own, not the ISO one.
const J_AND_T_COUNTRIES: ReadonlyMap<string, string> = new Map([['KSA', 'SA'], ['UAE', 'AE']]);
// The scans of a round to the recipient, whose courier is the recipient's.
const ROUND: ReadonlySet<string | undefined> = new Set(['out_for_delivery', 'failed_attempt', 'delivered']);
// The state of an order J&T has not picked up, which the tracker lists as a scan at the moment of the lookup.
const WAITING = normalizeStatusWording('Waiting for pick up');

// An import's clearance at the gateway in the Emirates, which J&T heads `Signed` as it does a delivery.
const CLEARED = /\bcompleted customs clearance\b/iu;
const CLEARED_LABEL = 'Customs Clearance';
// A parcel put on a station's shelf, before a round or after one that failed, which J&T heads `Delivering` as it does the round.
const SHELVED = normalizeStatusWording('Shelf Scan');
// The Emirates, as a scan names its branch's province or, under a city's name such as Al Ain, its country: their clock is an hour ahead of the one the lookup asks for.
const EMIRATE = /^(?:Abu Dhabi|Ajman|Dubai|Fujairah|Ras Al[- ]Khaimah|Sharjah|Umm Al[- ]Quwain)$/iu;

/** What the trackers that share this reply, each a J&T operation's own, do not share. */
export interface JAndTOperation {
  /** The operation's name, in its results and errors. */
  readonly provider: string;
  /** The waybill as the operation's tracker takes it. */
  readonly normalize: (raw: string) => string;
  /** The offset the request asks the scan times in, in minutes. */
  readonly requestOffset: number;
  /** The zone the scans are shown in when it is not the request's. */
  readonly zone?: string;
  readonly stage: (label: string) => ClassifiedWording | null;
}

const MIDDLE_EAST: JAndTOperation = {
  provider: PROVIDER, normalize: normalizeJAndTMiddleEastNumber, requestOffset: 3 * 60, stage: jAndTMiddleEastStage,
};

/**
 * From the oldest scan that sends the parcel back (`Return`), the scans are the way back: they carry
 * `provider_leg` `return`, a movement or round among them is the return under way, and the signature is
 * the sender's, not a delivery to the recipient. Events are newest first, and change in place.
 */
function wayBack(events: CarrierEvent[]): void {
  let start = events.length - 1;
  while (start >= 0 && !jAndTStartsReturn(events[start]!.description ?? '')
    && !(events[start]!.stage === 'returned' && events[start]!.stage_source === 'carrier_map')) start--;
  for (let index = start; index >= 0; index--) {
    const event = events[index]!;
    const stage = event.stage && returnLegStage(event.stage as Stage);
    events[index] = { ...event, ...(stage !== event.stage ? { stage, stage_source: 'carrier_map' } : {}),
      ...(event.stage === 'delivered' ? { description: 'Returned to the sender', original_description: event.original_description ?? event.description! } : {}),
      provider_leg: 'return' };
  }
}

/** A waybill for J&T Express Middle East's tracker, in upper case; anything else is not one it issues. */
export function normalizeJAndTMiddleEastNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'J&T Express Middle East waybills are JTE and twelve digits');
  return number;
}

/** Any waybill a record names must be the one asked; a record naming none is bound by the one-waybill request. */
function checkIdentity(row: Record<string, unknown>, number: string, { provider }: JAndTOperation): void {
  for (const key of IDENTITY) {
    const value = row[key];
    if (value === null || value === undefined || value === '') continue;
    if (typeof value !== 'string') throw new SchemaError(provider, `${provider} returned an invalid ${key}`);
    if (normalizeTrackingNumber(value).toUpperCase() !== number) {
      throw new IndeterminateError(provider, `${provider} answered for another waybill`);
    }
  }
}

/**
 * A scan's instant. The tracker turns each `scanTime` into the zone the request
 * names, so it is read at that offset, whichever country scanned the parcel.
 */
function scanInstant(row: Record<string, unknown>, operation: JAndTOperation): { iso: string; timestamp: number } {
  const match = WALL_CLOCK.exec(typeof row.scanTime === 'string' ? row.scanTime.trim() : '');
  const instant = match ? instantOf(`${match[1]}T${match[2]}`, operation) : null;
  if (!instant) throw new SchemaError(operation.provider, `${operation.provider} returned an invalid scan time`);
  return instant;
}

/** The instant of a wall clock in the zone the request names; null for one that does not exist. */
function instantOf(local: string, { requestOffset, zone }: JAndTOperation): { iso: string; timestamp: number } | null {
  const parsed = firstOccurrence(DateTime.fromISO(local, { zone: FixedOffsetZone.instance(requestOffset) }));
  // Luxon rolls 24:00 over to the next day; only a clock that reads back unchanged is kept.
  const iso = parsed.isValid && parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") === local
    ? (zone ? parsed.setZone(zone) : parsed).toISO({ suppressMilliseconds: true }) : null;
  return iso ? { iso, timestamp: parsed.toMillis() } : null;
}

/** The delivery a problem parcel was put off to: its day, and its hours where the sentence gives them. */
interface Scheduled { readonly day: string; readonly from?: string; readonly to?: string }

function scheduledDelivery(sentence: string, operation: JAndTOperation): Scheduled | null {
  const match = SCHEDULED.exec(sentence);
  if (!match) return null;
  const day = match[1]!;
  const [from, to] = [match[2], match[3]].map((clock) => (clock ? instantOf(`${day}T${clock}:00`, operation) : null));
  return from && to && from.timestamp < to.timestamp ? { day, from: from.iso, to: to.iso } : { day };
}

/** The scanning branch's country. */
const countryOf = (row: Record<string, unknown>): string => {
  const code = clean(row.scanNetworkCountryCode, 8).toUpperCase();
  return J_AND_T_COUNTRIES.get(code) ?? alpha3Country(code) ?? '';
};

/** The scanning branch's town, province and country, a province named as its town once. */
function branchPlace(row: Record<string, unknown>): string {
  const town = clean(row.scanNetworkCity, 100);
  const province = clean(row.scanNetworkProvince, 100);
  const named = [town, province.toLowerCase() === town.toLowerCase() ? '' : province].filter(Boolean);
  return named.length ? [...named, countryOf(row)].filter(Boolean).join(', ') : '';
}

/** Who took the parcel, who it is for and who brings it, as a scan names them. */
interface People { readonly signer: string; readonly recipient: string; readonly courier: Courier }
interface Courier { readonly name: string; readonly phone: string }

/** A round's courier and their phone. J&T can write their station after the name: "Sample Courier - Sample Station". */
const courierOf = (row: Record<string, unknown>): Courier => ({ name: clean(row.deliveryName, 80).replace(/\s+-\s.*$/, ''), phone: clean(row.deliveryMobile, 30) });

/** What a scan adds to its label: the round's courier and their phone, why a delivery failed and the courier's remark, or why the order was cancelled. */
function scanNote(row: Record<string, unknown>, stage: string | undefined, sentence: string): string {
  const cancelled = CANCELLED.get(clean(row.remark4, 40));
  if (cancelled) return cancelled;
  const told = [clean(row.failReason, 200), clean(row.remark, 200)];
  const parts = stage === 'out_for_delivery' ? [clean(row.deliveryName, 80), clean(row.deliveryMobile, 30)]
    : told.some(Boolean) ? told : (SENTENCE_REASON.exec(sentence)?.slice(1) ?? []).map((part) => clean(part, 200).replace(/\s*\.$/, ''));
  return [...new Set(parts.filter((part) => /[\p{L}\d]/u.test(part)))].join(', ');
}

/**
 * One scan: its instant, the label the page heads it with or the move its sentence tells, what the scan adds to it in brackets, the
 * sentence under it (`customerTracking`) as its original wording, its status code and the scanning
 * branch's town, province and country. The label stages it. The branch's contact and the pictures are not read. The
 * row of an order that waits for its pickup is no scan: its clock is the lookup's own, so it keeps none.
 */
function projectRow(row: Record<string, unknown>, number: string, operation: JAndTOperation): { key: string; timestamp: number; event: CarrierEvent; people: People; scheduled: Scheduled | null } {
  const { provider } = operation;
  checkIdentity(row, number, operation);
  if (row.status !== null && row.status !== undefined && typeof row.status !== 'string') {
    throw new SchemaError(provider, `${provider} returned an invalid scan status`);
  }
  const headed = textFromHtml(row.status, 120);
  if (!headed) throw new SchemaError(provider, `${provider} returned a scan without a status`);
  const sentence = clean(row.customerTracking, 1000);
  const scanType = clean(row.scanTypeName, 60);
  const label = CLEARED.test(sentence) ? CLEARED_LABEL : normalizeStatusWording(scanType) === SHELVED ? scanType
    : jAndTMiddleEastMove(headed, sentence) ?? headed;
  const emirates = countryOf(row) === 'AE' || EMIRATE.test(clean(row.scanNetworkProvince, 100));
  const clock = emirates ? { ...operation, zone: 'Asia/Dubai' } : operation;
  const { iso, timestamp } = scanInstant(row, clock);
  const raw = cleanScalar(row.statusCode, 8);
  const code = /^\d{1,4}$/.test(raw) ? raw : '';
  const location = branchPlace(row);
  const staged = operation.stage(label);
  const note = scanNote(row, staged?.stage, sentence);
  const description = note ? `${label} (${note})` : label;
  const shown = jAndTShown(sentence);
  const waiting = !code && !location && normalizeStatusWording(label) === WAITING;
  const event: CarrierEvent = {
    ...(waiting ? {} : { time: iso }),
    description,
    ...(shown && shown !== description ? { original_description: shown } : {}),
    ...(location ? { location } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  const people = { signer: clean(row.signer, 120) || clean(row.signName, 120) || jAndTReceiver(sentence), recipient: jAndTRecipient(sentence),
    courier: courierOf(row) };
  return { key: JSON.stringify([timestamp, code, description, location]), timestamp, event, people, scheduled: scheduledDelivery(sentence, clock) };
}

const isProblem = (event: CarrierEvent): boolean => PROBLEM_PARCEL.has(normalizeStatusWording(jAndTMiddleEastLabel(event.description ?? '')));
// Nobody met at the door or on the phone: after a failed attempt, the courier's next try, though no new round was scanned.
const NOBODY_MET = /\((?:No answer|Customer not home)\b/i;

// A parcel the courier could not collect from its sender, and the day that names is the next try to collect it.
const COLLECTION = /\(Pickup-/i;

/** The refusal or failure a reply that is not a success stands for. */
function failure(payload: Record<string, unknown>, provider: string): Error {
  const code = payload.code;
  const message = clean(payload.msg, 200);
  if (code === UNKNOWN_WAYBILL) return new NotFoundError(provider);
  if (code === DIGITS_REFUSED) {
    return new InputRequiredError(provider, 'phoneDigits', `${provider} has the parcel, but not for these phone digits`, { reason: 'phone_digits_mismatch' });
  }
  if (code === CAPTCHA_REQUIRED) return new ChallengeError(provider, `${provider} asked for a captcha before the lookup`);
  if (THROTTLED.test(message)) return new RateLimitedError(provider, undefined, `${provider} refused more lookups for now`);
  if (typeof code === 'number' && REFUSED_REQUEST.has(code)) {
    return new SchemaError(provider, `${provider} refused the lookup’s parameters`);
  }
  return new IndeterminateError(provider, `${provider} did not complete the lookup`);
}

/**
 * The reply of `getDetailByWaybillNo` for one waybill: `succ` with one answer
 * in `data`, which names the waybill in `keyword` and lists its scans in
 * `details`, newest first. An unknown waybill is code 135020020, which the
 * page reports as not found.
 */
export function parseJAndTOperation(payload: unknown, raw: string, operation: JAndTOperation): CarrierResult {
  const { provider } = operation;
  const number = operation.normalize(raw);
  if (!isRecord(payload) || typeof payload.succ !== 'boolean') throw new SchemaError(provider, `${provider} returned an invalid envelope`);
  if (!payload.succ) throw failure(payload, provider);
  const answers = payload.data;
  if (!Array.isArray(answers) || answers.length !== 1 || !isRecord(answers[0])) {
    throw new SchemaError(provider, `${provider} returned no single answer for the waybill`);
  }
  const answer = answers[0];
  if (typeof answer.keyword !== 'string' || !answer.keyword) throw new SchemaError(provider, `${provider} did not name the waybill it answered for`);
  checkIdentity(answer, number, operation);
  const rows = answer.details ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(provider, `${provider} returned invalid scans`);
  if (rows.length > MAX_ROWS) throw new SchemaError(provider, `${provider} returned an oversized history`);

  const seen = new Set<string>();
  const scans: { timestamp: number; index: number; event: CarrierEvent; people: People; scheduled: Scheduled | null }[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(provider, `${provider} returned an invalid scan`);
    const scan = projectRow(row, number, operation);
    if (seen.has(scan.key)) continue;
    seen.add(scan.key);
    scans.push({ timestamp: scan.timestamp, index: scans.length, event: scan.event, people: scan.people, scheduled: scan.scheduled });
  }
  // The page tells a waybill without scans that it cannot track it. J&T lists the waybill: an
  // unknown one has its own code.
  if (!scans.length) throw new NoHistoryError(provider, `${provider} lists the waybill without a scan`, { reason: 'listed' });
  // Newest first, as the page lists them; scans at one instant keep the reply's order.
  const sorted = scans.sort((a, b) => b.timestamp - a.timestamp || a.index - b.index);
  const newestFirst = sorted.map(({ event }) => event);
  // An import's pickup comes after its clearance and transit at the gateway branch: J&T
  // collecting it for the last mile, not the sender handing it over.
  // J&T's problem parcel after the courier's round is that round failing at the door: a failed attempt, also once the
  // parcel lies on the station's shelf again.
  let moved = false;
  let previous: Stage | undefined;
  for (const event of [...newestFirst].reverse()) {
    if (event.stage === 'accepted' && moved) event.stage = 'in_transit';
    if (event.stage === 'exception' && isProblem(event)
      && (previous === 'out_for_delivery' || (previous === 'failed_attempt' && NOBODY_MET.test(event.description ?? '')))) event.stage = 'failed_attempt';
    if (event.stage && event.stage !== 'registered') moved = true;
    if (event.stage && normalizeStatusWording(event.description ?? '') !== SHELVED) previous = event.stage as Stage;
  }
  wayBack(newestFirst);

  const newest = newestFirst[0]!;
  const staged = newestFirst.find((event) => event.stage);
  const stage = staged?.stage as Stage | undefined;
  const delivered = stage === 'delivered' ? staged!.time as string : null;
  const signer = stage === 'delivered' ? sorted[newestFirst.indexOf(staged!)]!.people.signer : '';
  const recipient = sorted.map(({ people }) => people.recipient).find(Boolean);
  // The newest scan of a round names its courier; who collected the parcel is somebody else.
  const courier = sorted.find(({ people }, index) => people.courier.name && ROUND.has(newestFirst[index]!.stage))?.people.courier;
  // The day the newest problem parcel was put off to stands until the parcel is back with its sender, delivered or scanned on a later day.
  const problem = sorted.find(({ event }) => isProblem(event));
  const planned = problem && !COLLECTION.test(problem.event.description!) ? problem.scheduled : null;
  const expected = planned && stage !== 'delivered' && !newest.provider_leg && planned.day >= (newest.time ?? '').slice(0, 10) ? planned : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    expected_delivery: expected ? expected.to ?? expected.day : null,
    ...(expected?.from ? { expected_delivery_from: expected.from } : {}),
    ...(delivered ? { delivered_at: delivered } : {}),
    ...(/\p{L}/u.test(signer) ? { signed_by: signer } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(courier ? { courier_name: courier.name, ...(courier.phone ? { courier_phone: courier.phone } : {}) } : {}),
    events: newestFirst.slice(0, MAX_EVENTS),
    ...(newestFirst.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

export const parseJAndTMiddleEast = (payload: unknown, raw: string): CarrierResult => parseJAndTOperation(payload, raw, MIDDLE_EAST);
