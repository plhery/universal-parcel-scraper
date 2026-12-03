/**
 * Emole Express's tracker, `GET /api/tracking?number=…&locale=…`, which its tracking page reads. A parcel's reply
 * is its status (1 to 6), its scans (`statuses`, each `description`, `place`, `date` and `time`) and its recipient
 * (`to`), which is not kept. A number it holds nothing for gets HTTP 404 with code `NOT_FOUND`.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { emoleStage, statusMap } from './status.js';

export const PROVIDER = 'Emole Express';
export const EMOLE_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
const CHALLENGE = /captcha|cloudflare|access denied|request rejected|just a moment/i;
// A scan's day, year first or last, and its time of day.
const YEAR_FIRST = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/;
const YEAR_LAST = /^(\d{1,2})[-./](\d{1,2})[-./](\d{4})$/;
const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** A shipment number as the tracking page takes it: digits, at most ten. */
export function normalizeEmoleNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 30 ? raw.replace(/\s+/g, '') : '';
  if (!/^\d{6,10}$/.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are six to ten digits`);
  return number;
}

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    if (CHALLENGE.test(text)) throw new ChallengeError(PROVIDER, `${PROVIDER} asked for a verification`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/** The tracker's refusal of a number: only its `NOT_FOUND` code is not found. */
export function emoleRefusal(text: string): Error {
  const body = json(text);
  if (isRecord(body) && body.code === 'NOT_FOUND') return new NotFoundError(PROVIDER);
  return new IndeterminateError(PROVIDER, `${PROVIDER} could not read the number`);
}

/** A scan's day and time of day, checked as a real date and time. */
function wallClock(dayText: unknown, timeText: unknown): string | null {
  const day = clean(dayText, 20);
  const time = TIME.exec(clean(timeText, 20));
  const first = YEAR_FIRST.exec(day);
  const last = first ? null : YEAR_LAST.exec(day);
  if (!time || (!first && !last)) return null;
  const [year, month, date] = (first ? [first[1], first[2], first[3]] : [last![3], last![2], last![1]]).map(Number) as [number, number, number];
  const [hour, minute] = [Number(time[1]), Number(time[2])];
  const check = new Date(Date.UTC(year, month - 1, date, hour, minute));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== date
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) return null;
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(date)}T${pad(hour)}:${pad(minute)}:${time[3] ?? '00'}`;
}

function scan(row: unknown): CarrierEvent | null {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
  const description = textFromHtml(row.description, 300);
  if (!description) return null;
  const local = wallClock(row.date, row.time);
  if (!local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  const location = textFromHtml(row.place, 120);
  const staged = classifyWording(description, 'in_transit');
  return { local_time: local, description, ...(location ? { location } : {}),
    ...(staged.source === 'none' ? {} : { stage: staged.stage, stage_source: staged.source }) };
}

/** The parcel's scans, newest first, with the stage of its status. */
export function parseEmoleReply(text: string, raw: string): CarrierResult {
  const number = normalizeEmoleNumber(raw);
  const body = json(text);
  if (!isRecord(body) || !Array.isArray(body.statuses)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel`);
  // The reply is the parcel the address asks for; a number it names must be that one.
  for (const field of ['number', 'trackingNumber', 'tracking_number']) {
    const named = body[field];
    if ((typeof named === 'string' || typeof named === 'number') && String(named).replace(/\s+/g, '') !== number) {
      throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
    }
  }
  if (body.statuses.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of body.statuses) {
    const event = scan(row);
    if (!event) continue;
    const key = JSON.stringify([event.local_time, event.description, event.location]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  const code = typeof body.status === 'number' || typeof body.status === 'string' ? String(body.status) : '';
  const coded = emoleStage(code);
  if (!events.length && !coded) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without scans`, { reason: 'listed' });
  // Newest first, whatever order the reply lists them in; its order breaks ties, newest first.
  events.reverse().sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0];
  // The parcel's status leads; the page shows a status it does not name as in transit, so the newest staged scan
  // leads then.
  const lead = coded ? undefined : leadingScan(events, statusMap);
  const stage = coded ?? (lead?.stage as Stage | undefined);
  const source = coded ? 'carrier_map' : lead?.stage_source ?? 'carrier_map';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest?.description ?? null,
    last_update: null,
    ...(latest ? { last_update_local: latest.local_time! } : {}),
    expected_delivery: null,
    events,
    ...(events.length ? {} : { summary_only: true }),
  };
}
