/**
 * Rows set aside from an answer: scans a carrier lists at their planned time, before they happen,
 * and a fallback's copies of rows a carrier wrote ahead (`withoutWrittenAhead`).
 */
import { DateTime } from 'luxon';
import { NoHistoryError } from '../errors/index.js';
import { explicitOffsetTime, firstOccurrence } from '../time/index.js';
import type { CarrierEvent, CarrierResult } from './index.js';

// A clock a few minutes fast is no plan.
export const CLOCK_SKEW_MS = 5 * 60_000;

const delivery = (event: CarrierEvent) => event.stage === 'delivered';

/**
 * `answer` without the events `drop` picks, or null when nothing is left of it. When the newest
 * event goes, the status is read again from the events left. When the delivery goes, when and by
 * whom the parcel was taken go with it.
 */
export function withoutEvents<T extends CarrierResult>(answer: T, drop: (event: CarrierEvent) => boolean): T | null {
  const events = answer.events ?? [];
  const kept = events.filter(event => !drop(event));
  const stale = typeof answer.last_update === 'string' && drop({ time: answer.last_update })
    || typeof answer.last_update_local === 'string' && drop({ local_time: answer.last_update_local });
  if (kept.length === events.length && !stale) return answer;
  if (!kept.length) return null;
  const undelivered = typeof answer.delivered_at === 'string' && drop({ time: answer.delivered_at })
    || events.some(event => delivery(event) && drop(event)) && !kept.some(delivery);
  const left: CarrierResult = { ...answer, events: kept };
  if (undelivered) {
    delete left.delivered_at;
    delete left.signed_by;
  }
  if (!stale && kept[0] === events[0]) return left as T;
  const newest = kept[0]!;
  const reread: CarrierResult = { ...left, status: 'unknown', last_status_text: newest.description ?? null, last_update: newest.time ?? null };
  delete reread.last_update_local;
  if (!newest.time && typeof newest.local_time === 'string') reread.last_update_local = newest.local_time;
  delete reread.current_stage;
  delete reread.current_stage_source;
  delete reread.provider_code;
  return reread as T;
}

/**
 * When a scan can have happened: its time, else the start of the day it is dated by alone on
 * `dayZone`, the clock a host starts that day on, or without one on the earliest clock (UTC+14).
 */
function earliest(event: CarrierEvent, dayZone: string | null): number {
  const timed = explicitOffsetTime(event.time);
  if (timed) return timed.timestamp;
  const day = typeof event.local_time === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(event.local_time) ? event.local_time : null;
  const start = day ? firstOccurrence(DateTime.fromISO(day, { zone: dayZone ?? 'UTC+14' })) : null;
  return start?.isValid ? start.toMillis() : -Infinity;
}

/**
 * A carrier's answer without the scans it dates more than a few minutes after `readAt`, for a
 * carrier that enters some scans at their planned time: they show once they are due. A scan dated
 * by its day alone is due once that day begins on `dayZone`.
 */
export function dueScans<T extends CarrierResult>(answer: T, provider: string, readAt = Date.now(), dayZone: string | null = null): T {
  const due = withoutEvents(answer, event => earliest(event, dayZone) > readAt + CLOCK_SKEW_MS);
  if (!due) throw new NoHistoryError(provider, `${provider} lists only scans still to come`, { reason: 'listed' });
  return due;
}
