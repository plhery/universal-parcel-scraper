/**
 * Pointpack's tracker. The tracking page at pointpack.pl asks `GET /rest/api/v1/tracking/<number>` with the header
 * `PointpackSourcePortal: POINTPACK_WEB`, and shows the reply, a list of scans, as a table: each scan's time
 * (`date`), the operator that made it (`operator`), its status code (`state`), place (`place`) and notes (`notes`).
 * The page words a code from its own table and drops a scan whose code it does not know. A number the tracker
 * does not hold gets Spring's HTTP 404 body, which names the route and the number.
 *
 * The page reads a time with `new Date()`, so a time with an offset is an instant; one without is kept as a wall
 * clock.
 */
import { DateTime } from 'luxon';
import { InvalidInputError, NoHistoryError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { pointpackGoesBack, pointpackStatus, statusMap } from './status.js';

export const PROVIDER = 'Pointpack';
export const POINTPACK_MAX_BYTES = 512 * 1024;
export const ROUTE = '/rest/api/v1/tracking/';
const MAX_EVENTS = 300;
// Pointpack ids are ten digits, or S or PX and ten digits, and the page also takes its partners' numbers:
// 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-03-14T10:32:05.000+00:00", as Spring writes a date, or another ISO time, with or without seconds,
// fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// DHL's notes on its scans: "Odebrał: <name>" under a delivery and "Przewidywane godziny doręczenia: 10:00-14:00" on the round.
const TAKEN = /^Odebra(?:ł|ła|ł\(a\)|ł\/a)\s*:\s*([^\d:]{2,80})$/iu;
const HOURS = /^Przewidywane godziny doręczenia\s*:\s*(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})\.?$/iu;
const CODE = /^[A-Z0-9_]{1,40}$/;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Pointpack number, upper case and without spaces, as the tracking page puts it in the address. */
export function normalizePointpackNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** The path an HTTP 404 body names when it is Spring's error body, else null. */
export function notFoundPath(body: string): string | null {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    return null;
  }
  return isRecord(reply) && reply.status === 404 && reply.error === 'Not Found' && typeof reply.path === 'string' ? reply.path : null;
}

/**
 * Whether an HTTP 404 body is the tracker's answer for this number: Spring's error body, naming the tracking route
 * with the whole number. A missing route answers with the same body, so the adapter also checks that the route is
 * there.
 */
export const isUnknownNumberReply = (body: string, number: string): boolean => notFoundPath(body) === `${ROUTE}${number}`;

/** A scan's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 946_684_800_000) return { time: new Date(value).toISOString() };
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/** The slot a round's note promises on the round's own day in Poland, or null. */
function slot(note: string, round: CarrierEvent): string | null {
  const [from, to] = (HOURS.exec(note)?.slice(1) ?? []).map((clock) => clock.padStart(5, '0'));
  const scanned = round.time ? DateTime.fromISO(round.time).setZone('Europe/Warsaw') : DateTime.fromISO(round.local_time!);
  return from && to && from < to && to < '24:00' && scanned.toFormat('HH:mm') < to ? `${scanned.toISODate()} ${from}–${to}` : null;
}

/**
 * The tracker's reply for one number: its scans newest first, worded and staged by their status codes. Of the
 * notes, which are free text, only who took the parcel and the round's hours are read. The operator is not.
 */
export function parsePointpackReply(body: string, raw: string): CarrierResult {
  normalizePointpackNumber(raw);
  if (/^\s*</.test(body)) throw new TransportError(PROVIDER, `${PROVIDER} tracker answered with a web page`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!Array.isArray(reply) || reply.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const notes = new Map<CarrierEvent, string>();
  for (const scan of reply) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const code = text(scan.state, 60);
    if (!CODE.test(code)) throw new SchemaError(PROVIDER, `${PROVIDER} returned a scan without its status`);
    const when = readClock(scan.date);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    // The page shows only the codes it can word.
    const known = pointpackStatus(code);
    if (!known) continue;
    const location = text(scan.place, 160);
    const key = JSON.stringify([when, code, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const event: CarrierEvent = { ...when, description: known.wording, provider_code: code, ...(location ? { location } : {}),
      ...(known.stage ? { stage: known.stage, stage_source: 'carrier_map' } : {}),
      ...(pointpackGoesBack(code) ? { return_state: 'under_way' as const } : {}) };
    notes.set(event, text(scan.notes, 300));
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  // A notice or a recipient's choice keeps the stage of the scan before it.
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const taken = stage === 'delivered' ? events.map((event) => (event.stage === 'delivered' ? TAKEN.exec(notes.get(event)!)?.[1]?.trim() : '')).find(Boolean) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    // A notice after the round, such as a new delivery day, takes the hours back.
    expected_delivery: stage === 'out_for_delivery' && lead === latest ? slot(notes.get(latest)!, latest) : null,
    ...(taken ? { signed_by: taken } : {}),
    events,
  };
}
