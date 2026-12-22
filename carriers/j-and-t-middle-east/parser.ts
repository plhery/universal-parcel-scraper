import { DateTime, FixedOffsetZone } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { firstOccurrence } from '../../core/time/index.js';
import { clean, cleanScalar, textFromHtml } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { jAndTReceiver, jAndTRecipient, jAndTShown } from '../j-and-t-au/wording.js';
import { jAndTMiddleEastLabel, jAndTMiddleEastStage } from './status.js';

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
const REQUEST_OFFSET = FixedOffsetZone.instance(3 * 60);
// The reply's codes the page reads: an unknown waybill, and a lookup that wants a solved captcha.
const UNKNOWN_WAYBILL = 135020020;
const CAPTCHA_REQUIRED = 1350200260;
// Missing or invalid request parameters: the lookup no longer takes the request as sent.
const REFUSED_REQUEST = new Set([999001010, 999001030]);
const THROTTLED = /too many|too frequent|frequently|rate limit|请求(?:过于)?频繁|访问(?:过于)?频繁/i;
// Fields that could name the waybill a scan belongs to; the answer names it in `keyword`.
const IDENTITY = ['waybillNo', 'billCode', 'keyword'] as const;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
const PROBLEM_PARCEL = normalizeStatusWording('Abnormal Parcel');
// The state of an order J&T has not picked up, which the tracker lists as a scan at the moment of the lookup.
const WAITING = normalizeStatusWording('Waiting for pick up');

// The stages a movement after the return began takes as the way back to the sender.
const TRIP: ReadonlySet<string> = new Set(['accepted', 'in_transit', 'out_for_delivery', 'delivered']);

/**
 * From the oldest scan the map reads as the return (`Return`), the scans are the way back: they carry
 * `provider_leg` `return`, and a movement, round or signature among them is the parcel going back to its
 * sender, not a delivery to the recipient. Events are newest first, and change in place.
 */
function wayBack(events: CarrierEvent[]): void {
  let start = events.length - 1;
  while (start >= 0 && !(events[start]!.stage === 'returned' && events[start]!.stage_source === 'carrier_map')) start--;
  for (let index = start; index >= 0; index--) {
    const event = events[index]!;
    events[index] = { ...event, ...(TRIP.has(event.stage ?? '') ? { stage: 'returned', stage_source: 'carrier_map' } : {}),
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
function checkIdentity(row: Record<string, unknown>, number: string): void {
  for (const key of IDENTITY) {
    const value = row[key];
    if (value === null || value === undefined || value === '') continue;
    if (typeof value !== 'string') throw new SchemaError(PROVIDER, `J&T Express Middle East returned an invalid ${key}`);
    if (normalizeTrackingNumber(value).toUpperCase() !== number) {
      throw new IndeterminateError(PROVIDER, 'J&T Express Middle East answered for another waybill');
    }
  }
}

/**
 * A scan's instant. The tracker turns each `scanTime` into the zone the request
 * names, so it is read at that offset, whichever country scanned the parcel.
 */
function scanInstant(row: Record<string, unknown>): { iso: string; timestamp: number } {
  const match = WALL_CLOCK.exec(typeof row.scanTime === 'string' ? row.scanTime.trim() : '');
  const local = match ? `${match[1]}T${match[2]}` : '';
  const parsed = firstOccurrence(DateTime.fromISO(local, { zone: REQUEST_OFFSET }));
  // Luxon rolls 24:00 over to the next day; only a clock that reads back unchanged is kept.
  const iso = match && parsed.isValid && parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") === local
    ? parsed.toISO({ suppressMilliseconds: true }) : null;
  if (!iso) throw new SchemaError(PROVIDER, 'J&T Express Middle East returned an invalid scan time');
  return { iso, timestamp: parsed.toMillis() };
}

/** Who took the parcel and who it is for, as a scan names them. */
interface People { readonly signer: string; readonly recipient: string }

/** What a scan adds to its label: the round's courier and their phone, or why a delivery failed and the courier's remark. */
function scanNote(row: Record<string, unknown>, stage: string | undefined): string {
  const parts = stage === 'out_for_delivery' ? [clean(row.deliveryName, 80), clean(row.deliveryMobile, 30)]
    : [clean(row.failReason, 200), clean(row.remark, 200)];
  return [...new Set(parts.filter((part) => /[\p{L}\d]/u.test(part)))].join(', ');
}

/**
 * One scan: its instant, the label the page heads it with, what the scan adds to it in brackets, the
 * sentence under it (`customerTracking`) as its original wording, its status code and the scanning
 * branch's town and province. The label stages it. The branch's contact and the pictures are not read. The
 * row of an order that waits for its pickup is no scan: its clock is the lookup's own, so it keeps none.
 */
function projectRow(row: Record<string, unknown>, number: string): { key: string; timestamp: number; event: CarrierEvent; people: People } {
  checkIdentity(row, number);
  if (row.status !== null && row.status !== undefined && typeof row.status !== 'string') {
    throw new SchemaError(PROVIDER, 'J&T Express Middle East returned an invalid scan status');
  }
  const label = textFromHtml(row.status, 120);
  if (!label) throw new SchemaError(PROVIDER, 'J&T Express Middle East returned a scan without a status');
  const { iso, timestamp } = scanInstant(row);
  const raw = cleanScalar(row.statusCode, 8);
  const code = /^\d{1,4}$/.test(raw) ? raw : '';
  const location = [clean(row.scanNetworkCity, 100), clean(row.scanNetworkProvince, 100)].filter(Boolean).join(', ');
  const staged = jAndTMiddleEastStage(label);
  const note = scanNote(row, staged?.stage), sentence = clean(row.customerTracking, 1000);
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
  const people = { signer: clean(row.signer, 120) || clean(row.signName, 120) || jAndTReceiver(sentence), recipient: jAndTRecipient(sentence) };
  return { key: JSON.stringify([timestamp, code, description, location]), timestamp, event, people };
}

/** The refusal or failure a reply that is not a success stands for. */
function failure(payload: Record<string, unknown>): Error {
  const code = payload.code;
  const message = clean(payload.msg, 200);
  if (code === UNKNOWN_WAYBILL) return new NotFoundError(PROVIDER);
  if (code === CAPTCHA_REQUIRED) return new ChallengeError(PROVIDER, 'J&T Express Middle East asked for a captcha before the lookup');
  if (THROTTLED.test(message)) return new RateLimitedError(PROVIDER, undefined, 'J&T Express Middle East refused more lookups for now');
  if (typeof code === 'number' && REFUSED_REQUEST.has(code)) {
    return new SchemaError(PROVIDER, 'J&T Express Middle East refused the lookup’s parameters');
  }
  return new IndeterminateError(PROVIDER, 'J&T Express Middle East did not complete the lookup');
}

/**
 * The reply of `getDetailByWaybillNo` for one waybill: `succ` with one answer
 * in `data`, which names the waybill in `keyword` and lists its scans in
 * `details`, newest first. An unknown waybill is code 135020020, which the
 * page reports as not found.
 */
export function parseJAndTMiddleEast(payload: unknown, raw: string): CarrierResult {
  const number = normalizeJAndTMiddleEastNumber(raw);
  if (!isRecord(payload) || typeof payload.succ !== 'boolean') throw new SchemaError(PROVIDER, 'J&T Express Middle East returned an invalid envelope');
  if (!payload.succ) throw failure(payload);
  const answers = payload.data;
  if (!Array.isArray(answers) || answers.length !== 1 || !isRecord(answers[0])) {
    throw new SchemaError(PROVIDER, 'J&T Express Middle East returned no single answer for the waybill');
  }
  const answer = answers[0];
  if (typeof answer.keyword !== 'string' || !answer.keyword) throw new SchemaError(PROVIDER, 'J&T Express Middle East did not name the waybill it answered for');
  checkIdentity(answer, number);
  const rows = answer.details ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'J&T Express Middle East returned invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'J&T Express Middle East returned an oversized history');

  const seen = new Set<string>();
  const scans: { timestamp: number; index: number; event: CarrierEvent; people: People }[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'J&T Express Middle East returned an invalid scan');
    const scan = projectRow(row, number);
    if (seen.has(scan.key)) continue;
    seen.add(scan.key);
    scans.push({ timestamp: scan.timestamp, index: scans.length, event: scan.event, people: scan.people });
  }
  // The page tells a waybill without scans that it cannot track it. J&T lists the waybill: an
  // unknown one has its own code.
  if (!scans.length) throw new NoHistoryError(PROVIDER, 'J&T Express Middle East lists the waybill without a scan', { reason: 'listed' });
  // Newest first, as the page lists them; scans at one instant keep the reply's order.
  const sorted = scans.sort((a, b) => b.timestamp - a.timestamp || a.index - b.index);
  const newestFirst = sorted.map(({ event }) => event);
  // An import's pickup comes after its clearance and transit at the gateway branch: J&T
  // collecting it for the last mile, not the sender handing it over.
  // J&T's problem parcel right after the courier's round is that round failing at the door: a failed attempt.
  let moved = false;
  let previous: Stage | undefined;
  for (const event of [...newestFirst].reverse()) {
    if (event.stage === 'accepted' && moved) event.stage = 'in_transit';
    if (event.stage === 'exception' && previous === 'out_for_delivery' && normalizeStatusWording(jAndTMiddleEastLabel(event.description ?? '')) === PROBLEM_PARCEL) {
      event.stage = 'failed_attempt';
    }
    if (event.stage && event.stage !== 'registered') moved = true;
    if (event.stage) previous = event.stage as Stage;
  }
  wayBack(newestFirst);

  const newest = newestFirst[0]!;
  const staged = newestFirst.find((event) => event.stage);
  const stage = staged?.stage as Stage | undefined;
  const delivered = stage === 'delivered' ? staged!.time as string : null;
  const signer = stage === 'delivered' ? sorted[newestFirst.indexOf(staged!)]!.people.signer : '';
  const recipient = sorted.map(({ people }) => people.recipient).find(Boolean);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    expected_delivery: null,
    ...(delivered ? { delivered_at: delivered } : {}),
    ...(/\p{L}/u.test(signer) ? { signed_by: signer } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    events: newestFirst.slice(0, MAX_EVENTS),
    ...(newestFirst.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
