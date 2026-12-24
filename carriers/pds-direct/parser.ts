/**
 * PDS Direct's tracker. The tracking page at webportal.pdsdirect.co.uk/tracktrace, a Vue app, asks
 * `PDS/Order/GetTrackTraceInfo/?reference=` for the reference and reads a JSON reply: the delivery's status
 * name (`status`) and badge colour (`trackingKleur`), the order (`order`: its ids, whether it is a
 * collection (`isPickup`), the collection and delivery stops with their addresses, timeslots, drivers and
 * proof of delivery, the goods, a photo and a signature) and the scans (`milestones`: `dateTime`,
 * `description`). It answers `null` for a reference it holds no order under in the window its page keeps,
 * 30 days, which the page words "The reference was not found".
 *
 * The page turns each time without an offset into a date in the browser's own zone, so a scan's time is a
 * wall clock.
 */
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { pdsDirectReference } from './number.js';

export const PROVIDER = 'PDS Direct';
// A reply can carry the delivery's photo and signature as base64 images.
export const PDS_DIRECT_MAX_BYTES = 4 * 1024 * 1024;
const MAX_EVENTS = 300;
// PDS publishes no layout; its tracking links carry a GUID. 4 to 64 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{3,63}$/;
// .NET's "2026-03-14T10:32:05", with or without a fraction and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/;
// Cloudflare fronts the portal.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|cf-browser-verification/i;

/** PDS's scans are free text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** Whether a reply is Cloudflare's browser check rather than the tracker's answer. */
export function challenged(body: string): boolean {
  return CHALLENGE.test(body.slice(0, 64_000));
}

/** A PDS reference, upper case and without spaces, a bare GUID with its hyphens back, as its tracking links carry it. */
export function normalizePdsDirectNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} references are 4 to 64 letters, digits and hyphens`);
  return pdsDirectReference(number);
}

/** Whether year, month, day, hour and minute name a real time. */
function real(year: number, month: number, day: number, hour = 0, minute = 0): boolean {
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day && check.getUTCHours() === hour;
}

/** A scan's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  if (!real(year, month, day, hour, minute)) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/** A calendar day from a .NET date or date and time, or null. */
function readDay(value: unknown): string | null {
  const match = DAY.exec(text(value, 40));
  return match && real(Number(match[1]), Number(match[2]), Number(match[3])) ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

/** Two hours of a day, as "10:00 - 14:00" or "10:00:00-14:00:00", or nothing when they are no window. */
function readHours(value: string): string {
  const [, from, until] = /^((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d)? ?[-–] ?((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d)?$/.exec(value) ?? [];
  return from && until && from < until ? `${from}–${until}` : '';
}

/**
 * The day the page gives for the delivery: the planned date when it shows the ETA, with its "ETA window" or else the
 * hours of its timeslot, and the due date otherwise. A collection's order has none.
 */
function expectedDay(order: Record<string, unknown>): string | null {
  if (order.isPickup === true || !isRecord(order.delivery)) return null;
  if (order.showETADateInsteadOfDueDate !== true) return readDay(order.delivery.dueDate);
  const day = readDay(order.delivery.date), { etaWindow, timeFrom, timeUntil } = order.delivery;
  const hours = readHours(text(etaWindow, 40)) || readHours(`${text(timeFrom, 20)}-${text(timeUntil, 20)}`);
  return day && hours ? `${day} ${hours}` : day;
}

/** The recipient, the driver and who signed, from the delivery stop. A collection's order has none. */
function deliveryDetails(order: Record<string, unknown>, stage: Stage | undefined): Partial<CarrierResult> {
  if (order.isPickup === true || !isRecord(order.delivery)) return {};
  const { address, driver, podName } = order.delivery;
  const field = (key: string) => (isRecord(address) ? text(address[key], 160) : '');
  const lines = [field('adres'), field('addressSecondary'), [field('zipcode'), field('city')].filter(Boolean).join(' ')].filter(Boolean);
  const signer = stage === 'delivered' ? text(podName, 120) : '';
  // A driver given as a number is a staff number.
  const name = stage !== 'returned' && /\p{L}/u.test(text(driver, 120)) && !/\d/.test(text(driver, 120)) ? text(driver, 120) : '';
  const country = countryCode(field('country'));
  return { ...(field('name') ? { receiver_name: field('name') } : {}), ...(lines.length ? { receiver_address: lines.join('\n') } : {}),
    ...(country ? { destination_country: country } : {}), ...(signer ? { signed_by: signer } : {}), ...(name ? { courier_name: name } : {}) };
}

/**
 * The tracker's reply for one reference: the scans newest first, staged by their wording, and the
 * delivery's stage by its status name, else by its newest staged scan. `null` is not found. The reply does
 * not echo the reference, so it cannot be bound to it.
 */
export function parsePdsDirectReply(body: string, raw: string): CarrierResult {
  normalizePdsDirectNumber(raw);
  if (challenged(body)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (reply === null) throw new NotFoundError(PROVIDER, `${PROVIDER} holds no order under this reference in its 30-day window`);
  if (!isRecord(reply) || !isRecord(reply.order)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const scans = reply.milestones ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
  if (reply.status !== undefined && reply.status !== null && typeof reply.status !== 'string') {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(scan.description, 300);
    if (!description) continue;
    const when = readClock(scan.dateTime);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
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
  const statusName = text(reply.status, 120);
  const named = statusName ? classifyWording(statusName, 'in_transit') : null;
  const lead = leadingScan(events, statusMap);
  const [stage, source] = named && named.source !== 'none' ? [named.stage, named.source]
    : lead?.stage ? [lead.stage as Stage, lead.stage_source ?? 'carrier_map'] : [undefined, undefined];
  const eta = stage === 'delivered' ? null : expectedDay(reply.order);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: statusName || latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: eta,
    ...deliveryDetails(reply.order, stage),
    events,
  };
}
