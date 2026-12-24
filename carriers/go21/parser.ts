/**
 * GO21's tracking page is a React Router route whose form posts the number to the route's action. The route's `.data`
 * address answers with the action's data as a turbo-stream: `milestoneData`, the parcel's milestones newest first, and
 * an `error` sentence when there are none. A milestone has a type, a sentence and a date; nothing in the reply repeats
 * the number asked.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { listsNewestFirst } from '../../core/result/order.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { decodeTurboStream } from '../../core/transport/turboStream.js';
import { isRecord } from '../../core/types.js';
import { go21Stage } from './status.js';

export const PROVIDER = 'GO21';
export const CARRIER = 'go21';
export const GO21_MAX_BYTES = 512 * 1024;
/** GO21 delivers only in the Philippines, which keep one offset all year. */
export const GO21_ZONE = 'Asia/Manila';

const MAX_MILESTONES = 300;
const NOT_FOUND = /^No package found\b/i;
// "2026-03-05T14:18:00.000Z": the facility's wall clock. The page prints it as it stands, so its Z is no offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d{1,9})?Z?$/;
// A failed attempt has its day alone.
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
// "Shipment was successfully delivered to ultimate cnee, <name>": who took the parcel stands after the comma.
const DELIVERED_TO = /^(Shipment was successfully delivered to [^,]{1,80}?)\s*,\s*(\S.*)$/i;

/** A number for GO21's tracker, in capitals. Only twelve digits are known; its form takes any text. */
export function normalizeGo21Number(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!/^[0-9A-Z]{8,30}$/.test(number) || !/\d{4}/.test(number)) {
    throw new InvalidInputError(PROVIDER, 'GO21 numbers are letters and digits, twelve digits as a rule');
  }
  return number;
}

function wallClock(value: unknown): string {
  const text = typeof value === 'string' ? value : '';
  const clock = CLOCK.exec(text);
  const day = clock ?? DAY.exec(text);
  const calendar = day ? calendarDay(Number(day[1]), Number(day[2]), Number(day[3])) : null;
  if (!calendar) throw new SchemaError(PROVIDER, 'GO21 returned an invalid milestone date');
  return clock ? `${calendar}T${clock[4]}:${clock[5]}:${clock[6]}` : calendar;
}

function milestone(row: unknown): { event: CarrierEvent; taker: string } {
  const sentence = isRecord(row) ? clean(row.message, 500) : '';
  if (!isRecord(row) || !sentence) throw new SchemaError(PROVIDER, 'GO21 returned an invalid milestone');
  const taken = DELIVERED_TO.exec(sentence);
  const description = taken ? taken[1]! : sentence;
  const staged = go21Stage(description);
  return {
    event: { local_time: wallClock(row.dateCreatedTime), description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) },
    taker: taken && staged?.stage === 'delivered' ? clean(taken[2], 120) : '',
  };
}

/** The milestones GO21's tracker gives for one number, newest first. */
export function parseGo21Stream(stream: string): CarrierResult {
  const decoded = decodeTurboStream(stream, PROVIDER);
  const data = isRecord(decoded) && isRecord(decoded.data) ? decoded.data : null;
  if (!data || !Array.isArray(data.milestoneData)) throw new SchemaError(PROVIDER, 'GO21 returned an answer without its milestones');
  const rows: readonly unknown[] = data.milestoneData;
  if (!rows.length) {
    if (typeof data.error === 'string' && NOT_FOUND.test(data.error.trim())) throw new NotFoundError(PROVIDER, 'GO21 has no package for this number');
    throw new NoHistoryError(PROVIDER);
  }
  if (rows.length > MAX_MILESTONES) throw new SchemaError(PROVIDER, 'GO21 returned an oversized history');
  const milestones = rows.map(milestone);
  // An attempt with its day alone stands where GO21 lists it, after that day's round, so only the clocks tell the order.
  if (listsNewestFirst(milestones.map(({ event }) => event).filter(({ local_time: at }) => at!.includes('T'))) === false) milestones.reverse();
  const events = milestones.map(({ event }) => event);
  const newest = events.find((event) => event.stage);
  const stage = newest?.stage as Stage | undefined;
  const taker = stage === 'delivered' ? milestones.find((row) => row.taker)?.taker : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: newest!.stage_source! } : {}),
    last_status_text: events[0]!.description!,
    last_update: null,
    last_update_local: events[0]!.local_time!,
    expected_delivery: null,
    ...(taker ? { signed_by: taker } : {}),
    timezone: GO21_ZONE,
    events,
  };
}
