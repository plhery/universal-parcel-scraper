/**
 * Domina's tracker. The page at tracking.domina.com.co reads a picture CAPTCHA from
 * `trackingbk.infokairos.com.co/api/v1/captcha`, whose `captcha` cookie holds the answer in base64, and posts the
 * answer and the guía as JSON (`captcha`, `trackingId`) to `/api/v1/tracking` with that cookie. A known guía gets
 * `success` and the shipment (`tracking`): the guía as the page shows it (`externalGuide`), the sender, the
 * recipient, the origin and destination, the status and the history (`tracking`: `date`, `status`), newest first.
 * An unknown guía gets HTTP 404 and "Tracking doesn't exist!"; a wrong or missing CAPTCHA gets `success` false
 * and a message.
 *
 * The reply's times carry no offset unless the server writes one: a time without one is a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Domina';
export const DOMINA_MAX_BYTES = 256 * 1024;
export const UNKNOWN_GUIDE = "Tracking doesn't exist!";
const MAX_EVENTS = 300;
// Domina publishes no layout; its page gives an eight-digit example, and the public guías are eleven digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,20}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const ISO_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/u;
// "14/03/2026 10:32:05", "14/03/2026 10:32 a. m." or "14/03/2026 10:32:05 PM": day first, as Colombia writes it.
const DAY_FIRST_CLOCK = /^(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([ap])\.?\s*m\.?)?$/iu;

/** Domina's statuses are Spanish wording without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');
const guide = (value: string) => value.toUpperCase().replace(/[\s-]+/gu, '');
const two = (value: number) => String(value).padStart(2, '0');

/** A Domina guía, upper case and without spaces, as the page sends it. */
export function normalizeDominaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? guide(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} guías are 6 to 20 letters and digits`);
  return number;
}

/** A row's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const written = text(value, 40);
  const iso = ISO_CLOCK.exec(written);
  if (iso) {
    const day = calendarDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (!day || Number(iso[4]) > 23 || Number(iso[5]) > 59 || Number(iso[6] ?? 0) > 59) return null;
    const wall = `${day}T${iso[4]}:${iso[5]}:${iso[6] ?? '00'}`;
    if (!iso[7]) return { local_time: wall };
    const offset = iso[7] === 'Z' ? 'Z' : iso[7].replace(/^([+-]\d{2}):?(\d{2})$/u, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  const dayFirst = DAY_FIRST_CLOCK.exec(written);
  if (!dayFirst) return null;
  const day = calendarDay(Number(dayFirst[3]), Number(dayFirst[2]), Number(dayFirst[1]));
  let hour = Number(dayFirst[4]);
  const half = dayFirst[7]?.toLowerCase();
  if (half && (hour < 1 || hour > 12)) return null;
  if (half) hour = (hour % 12) + (half === 'p' ? 12 : 0);
  if (!day || hour > 23 || Number(dayFirst[5]) > 59 || Number(dayFirst[6] ?? 0) > 59) return null;
  return { local_time: `${day}T${two(hour)}:${dayFirst[5]}:${dayFirst[6] ?? '00'}` };
}

/** Whether a 404's body is the tracker's answer for an unknown guía, rather than a moved route. */
export function isUnknownGuide(body: string): boolean {
  try {
    const reply: unknown = JSON.parse(body);
    return isRecord(reply) && reply.message === UNKNOWN_GUIDE;
  } catch {
    return false;
  }
}

/**
 * The shipment for one guía: its history newest first, staged by its wording, its status, the sender, the
 * recipient and the destination. The origin is not kept.
 */
export function parseDominaReply(body: string, raw: string): CarrierResult {
  const number = normalizeDominaNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.trim());
  } catch (cause) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.message === UNKNOWN_GUIDE) throw new NotFoundError(PROVIDER);
  // A wrong, expired or missing CAPTCHA: "CAPTCHA incorrecto. Intente de nuevo.", "CAPTCHA expirado. Solicita uno nuevo."
  if (reply.success !== true) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  const shipment = reply.tracking;
  if (!isRecord(shipment)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  const echoed = [shipment.externalGuide, shipment.trackingId].map((value) => guide(text(value, 64))).filter(Boolean);
  if (echoed.length && !echoed.includes(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another guía`);
  const rows = shipment.tracking ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history row`);
    const description = text(row.status, 300);
    if (!description) continue;
    const when = readClock(row.date);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history time`);
    const key = JSON.stringify([when, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...when, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  const status = text(shipment.status, 200);
  if (!events.length && !status) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const worded = status ? classifyWording(status, 'in_transit') : null;
  const stated = worded && worded.source !== 'none' ? worded : null;
  const [sender, recipient, written] = [text(shipment.sender, 160), text(shipment.recipient, 160), text(shipment.destination, 160)];
  // A town by its name, not by its number.
  const destination = /\p{L}{3}/u.test(written) && !/\d/.test(written) ? written : '';
  const parties = {
    ...(sender ? { sender_name: sender } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(destination ? { receiver_address: destination } : {}),
  };
  if (!events.length) {
    return {
      status: stated ? languageStageStatus(stated.stage) : 'unknown',
      ...(stated ? { current_stage: stated.stage, current_stage_source: stated.source } : {}),
      last_status_text: status,
      last_update: null,
      expected_delivery: null,
      ...parties,
      summary_only: true,
      events: [],
    };
  }

  // Newest first, as the page lists them; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = (stated?.stage ?? lead?.stage) as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: stated ? stated.source : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: status || latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...parties,
    events,
  };
}
