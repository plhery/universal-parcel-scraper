/**
 * Globex Post's tracker. The home page's tracking form asks `globexpost.com/tracking/{number}/` for the
 * parcel, which answers JSON: the events (`data`, each with a `timestamp` and an `action`) and, when
 * customs duties are due, the link to pay them (`customs_payment_url`). A number it holds nothing for
 * gets an empty list.
 *
 * The page prints an event's time as the reply gives it, so a time without an offset is a wall clock.
 */
import { InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Globex Post';
export const GLOBEX_POST_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// Globex Post publishes no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const ISO_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// "14.03.2026 10:32", as Ukrainian pages write a time, with or without seconds.
const DOTTED_CLOCK = /^(\d{2})\.(\d{2})\.(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** Globex Post's events are free text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Globex Post number, upper case and without spaces. */
export function normalizeGlobexPostNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** A date and time checked as real, as a wall clock. */
function wallClock(year: string, month: string, day: string, hour: string, minute: string, second: string | undefined): string | null {
  const [y, m, d, h, min] = [year, month, day, hour, minute].map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(y, m - 1, d, h, min));
  if (check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d || check.getUTCHours() !== h || min > 59 || Number(second ?? 0) > 59) return null;
  return `${year}-${month}-${day}T${hour.padStart(2, '0')}:${minute}:${second ?? '00'}`;
}

/** An event's time: an instant when it states its offset, else a wall clock. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const raw = text(value, 40);
  const iso = ISO_CLOCK.exec(raw);
  if (iso) {
    const wall = wallClock(iso[1]!, iso[2]!, iso[3]!, iso[4]!, iso[5]!, iso[6]);
    if (!wall) return null;
    if (!iso[7]) return { local_time: wall };
    const offset = iso[7] === 'Z' ? 'Z' : iso[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  const dotted = DOTTED_CLOCK.exec(raw);
  if (!dotted) return null;
  const wall = wallClock(dotted[3]!, dotted[2]!, dotted[1]!, dotted[4]!, dotted[5]!, dotted[6]);
  return wall ? { local_time: wall } : null;
}

/** The parcel's events newest first, staged by their wording, and the customs hold the payment link shows. */
export function parseGlobexPostReply(body: string, raw: string): CarrierResult {
  normalizeGlobexPostNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const scans = reply.data;
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of events`);
  const payment = reply.customs_payment_url ?? null;
  if (payment !== null && typeof payment !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid payment link`);
  // The page shows "held by customs, duties due" beside the link; the link itself is the recipient's and is dropped.
  const dutiesDue = Boolean(payment?.trim());
  if (!scans.length && !dutiesDue) throw new NotFoundError(PROVIDER);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
    const description = text(scan.action, 300);
    if (!description) continue;
    const when = readClock(scan.timestamp);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event time`);
    const key = JSON.stringify([when, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...when, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage: Stage | undefined = dutiesDue ? 'customs' : (lead?.stage as Stage | undefined);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: dutiesDue ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}
