/**
 * Jakeluyhtiö Suomi's tracker. The tracking page at seuranta.jakeluyhtio.fi reads the number from its address
 * and asks `JYS-ack-history-PROD` for it as `document_id`. The service answers a number it holds with a list of
 * shipments: the number (`documentId`), the destination postcode and town, the weight in grams, the estimated
 * delivery day (`deliveryDate`), another tracking code (`externalCode`) and the steps (`ackHistory`), newest
 * first, each with its time (`ackTime`), its place and its wording in Finnish, English and Swedish
 * (`trackingPageDescriptions`). A number it does not hold gets HTTP 404 and "Not found with the given
 * document_id"; the page then says "Didn't find any packages for Item ID".
 *
 * The page reads a step's time with the browser's clock, so a time without an offset is a wall clock.
 */
import { DateTime } from 'luxon';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Jakeluyhtiö Suomi';
export const JAKELUYHTIO_MAX_BYTES = 512 * 1024;
/** The whole body of the service's HTTP 404 for a number it does not hold. */
export const NOT_FOUND_REPLY = 'Not found with the given document_id';
const ZONE = 'Europe/Helsinki';
const MAX_SHIPMENTS = 50;
const MAX_EVENTS = 300;
// The tracker publishes no layout and its field takes 40 characters: 5 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,40}$/;
// "2026-10-12T07:42:00.000Z", "2026-10-12 07:42:00" or without seconds, with or without an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const DAY = /^(\d{4}-\d{2}-\d{2})(?:T00:00(?::00(?:\.0+)?)?)?$/;

/** The steps' wording carries no code, and no real reply has shown it yet: the shared rules stage it. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/[\s-]+/gu, '');

/** A Jakeluyhtiö Suomi shipment number, upper case and without spaces. */
export function normalizeJakeluyhtioNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters and digits`);
  return number;
}

/** A step's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  if (typeof value === 'number' && Number.isFinite(value) && value > 946_684_800_000) return { time: new Date(value).toISOString() };
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, Number(match[6] ?? 0)));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
  }
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return { local_time: wall };
  const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

/** The estimated delivery day, as the page shows it in Finland; nothing when it is missing or unreadable. */
function deliveryDay(value: unknown): string | null {
  const raw = text(value, 40);
  const day = DAY.exec(raw)?.[1];
  // UTC checks the calendar fields of a bare day; an instant is read on Finland's calendar.
  if (day) return DateTime.fromISO(day, { zone: 'UTC' }).isValid ? day : null;
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/.test(raw)) return null;
  const instant = DateTime.fromISO(raw, { setZone: true });
  return instant.isValid ? instant.setZone(ZONE).toISODate() : null;
}

/** One shipment's steps, newest first, staged by their English wording. */
function readSteps(shipment: Record<string, unknown>): CarrierEvent[] {
  const steps = shipment.ackHistory ?? [];
  if (!Array.isArray(steps) || steps.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const step of steps) {
    if (!isRecord(step)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step`);
    const wordings = step.trackingPageDescriptions;
    if (!isRecord(wordings)) throw new SchemaError(PROVIDER, `${PROVIDER} returned a step without wording`);
    const description = text(wordings.en, 300) || text(wordings.fi, 300) || text(wordings.sv, 300);
    if (!description) continue;
    const when = readClock(step.ackTime);
    const location = text(step.location, 160);
    const key = JSON.stringify([when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...when, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  // Newest first, as the service lists them; the reply's order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  return events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
}

/**
 * The service's list for one number: the shipment of that number with the newest step, as one number can hold
 * several. The destination postcode and town are all it says of the recipient's address.
 */
export function parseJakeluyhtioReply(body: string, raw: string): CarrierResult {
  const number = normalizeJakeluyhtioNumber(raw);
  if (body.trim() === NOT_FOUND_REPLY) throw new NotFoundError(PROVIDER);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!Array.isArray(reply) || reply.length > MAX_SHIPMENTS || !reply.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of shipments`);
  }
  if (!reply.length) throw new NotFoundError(PROVIDER);
  const shipments = reply.filter((shipment) => typeof shipment.documentId === 'string' && squeeze(shipment.documentId) === number);
  if (!shipments.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);

  const read = shipments.map((shipment) => ({ shipment, events: readSteps(shipment) })).filter(({ events }) => events.length);
  if (!read.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const key = (events: CarrierEvent[]) => events[0]!.time ?? events[0]!.local_time!;
  const { shipment, events } = read.reduce((newest, candidate) => (key(candidate.events) > key(newest.events) ? candidate : newest));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const eta = stage === 'delivered' ? null : deliveryDay(shipment.deliveryDate);
  const grams = typeof shipment.weight === 'number' && Number.isFinite(shipment.weight) && shipment.weight > 0 ? shipment.weight : null;
  const address = [cleanScalar(shipment.postalCode, 16), text(shipment.city, 120)].filter((part) => /[\p{L}\p{N}]/u.test(part)).join(' ');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: eta,
    ...(grams !== null ? { weight_kg: Math.round(grams) / 1000 } : {}),
    ...(address ? { receiver_address: address } : {}),
    events,
  };
}
