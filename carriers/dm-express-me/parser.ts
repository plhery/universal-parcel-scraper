/**
 * DM Express's tracker. The tracking page at track.dmexpress.me asks
 * `api.dmexpress.me/api/public/track` for the number as `code`, without a session or CAPTCHA. A
 * shipment it holds comes back as `package` (its number `tracking_id`, its status name `status`, the
 * sender's and recipient's names, phone, address and town, the pickup and delivery dates and the
 * delivery vehicle's last position) and `timeline`, the statuses it went through, each with its
 * `status` name and `date`. A number it does not hold gets HTTP 404 and the message "Paket nije
 * pronađen", "parcel not found".
 *
 * The page parses a status's date with moment and shows it unchanged: a date without an offset is
 * a wall clock.
 */
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { dmExpressStage, dmExpressWording, statusMap } from './status.js';

export const PROVIDER = 'DM Express';
// A shipment's reply is a few kilobytes.
export const DM_EXPRESS_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 200;
// The page's example is four letters, two digits, two letters and two digits; it also takes the
// shipment's external number. 6 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,9})?(Z|[+-]\d{2}:?\d{2})?$/;
// The API's message for a number it does not hold.
const NOT_FOUND = /^paket nije prona(?:đ|dj|d)en\.?$/i;

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A DM Express number, upper case and without spaces, as the tracking page sends it. */
export function normalizeDmExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters, digits and hyphens`);
  return number;
}

/** A status's date: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status date`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status date`);
  }
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return { local_time: wall };
  const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/**
 * The tracker's reply for one number, by its HTTP status: 200 with the shipment, 404 with the
 * not-found message, or a refusal.
 */
export function parseDmExpressReply(body: string, raw: string, httpStatus = 200): CarrierResult {
  const number = normalizeDmExpressNumber(raw);
  const reply = parseJson(body);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (httpStatus === 404) {
    if (NOT_FOUND.test(text(reply.message, 120))) throw new NotFoundError(PROVIDER);
    // Another 404, such as a missing route, is a moved tracker.
    throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: httpStatus });
  }
  if (httpStatus !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`, { status: httpStatus });
  const shipment = reply.package;
  if (!isRecord(shipment)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  // The tracker also finds a shipment by its external number, which the reply does not repeat.
  const ownNumber = typeof shipment.tracking_id === 'string' ? squeeze(shipment.tracking_id) : '';
  if (!ownNumber) throw new SchemaError(PROVIDER, `${PROVIDER} returned a shipment without its number`);
  const timeline = reply.timeline ?? [];
  if (!Array.isArray(timeline) || timeline.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid timeline`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const entry of timeline) {
    if (!isRecord(entry)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
    const description = text(entry.status, 200);
    if (!description) continue;
    const when = readClock(entry.date);
    const key = JSON.stringify([when, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = dmExpressWording(description);
    events.push({ ...when, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }

  const current = text(shipment.status, 200);
  const coded = current ? dmExpressStage(current) : undefined;
  const [sender, receiver] = [text(shipment.sender_name, 160), text(shipment.receiver_name, 160)];
  const address = [text(shipment.receiver_address, 200), text(shipment.receiver_city, 100)].filter(Boolean).join('\n');
  const identity = {
    ...(ownNumber !== number ? { canonical_tracking_number: ownNumber } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
  };
  if (!events.length) {
    // A shipment the tracker holds, with its status and no dated step.
    const worded = current ? dmExpressWording(current) : null;
    return {
      status: worded ? languageStageStatus(worded.stage) : 'unknown',
      ...(worded ? { current_stage: worded.stage, current_stage_source: worded.source } : {}),
      last_status_text: current || null,
      last_update: null,
      expected_delivery: null,
      ...identity,
      ...(worded?.stage === 'delivered' ? {} : unreadEstimates({ 'package.delivery_date': shipment.delivery_date })),
      summary_only: true,
      events,
    };
  }

  // Newest first; steps at the same clock keep the tracker's order.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  // The shipment's status is its state; the timeline leads when the status is not one of DM Express's names.
  const stage = coded ?? (lead?.stage as Stage | undefined);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: coded ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: current || latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...identity,
    // The day beside a delivered parcel; no reply has shown whether it is a plan before that.
    ...(stage === 'delivered' ? {} : unreadEstimates({ 'package.delivery_date': shipment.delivery_date })),
    events,
  };
}
