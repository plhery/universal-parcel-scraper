/**
 * Courier Express Malta's tracker, a white label of the Onro delivery platform. The tracker at
 * track.courierexpressmalta.com asks its own origin's `/api/v1/customer/order/track` for an order:
 * by its order code as `code` from the search box, or by the tracking code of a delivery link as
 * `trackCode`; a link to one stop (`/d/<code>`) asks `/track-dropoffs` with `trackCode`. A found
 * order comes back as `data.order` (its `code`, `trackOrderCode`, `type`, `status` and
 * `statusDescription` by language, the driver, the pickup and the drop-offs with their contacts and
 * proofs) and `data.events`, each with its `orderStatusDescription` by language and its `createdAt`,
 * which the page reads as an instant. An unknown code gets HTTP 400, `code` -400 and "Order not found".
 * The page shows no events for an on-demand order.
 */
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { onroEventStage, onroStatusStage, statusMap } from './status.js';

export const PROVIDER = 'Courier Express Malta';
// An order's reply is a few kilobytes, more with its proofs' links.
export const COURIER_EXPRESS_MALTA_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The search box asks four characters or more; order and tracking codes are letters and digits.
const NUMBER = /^[A-Za-z0-9_-]{4,64}$/;
// An ISO time with its offset, as the page passes it to Date.
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;
// The stages at which the order's driver is the one who brings the parcel.
const ROUND: ReadonlySet<Stage> = new Set<Stage>(['out_for_delivery', 'failed_attempt', 'delivered']);
// Milliseconds since 1970 from 2000 to 2100.
const EPOCH_MS = { min: 946_684_800_000, max: 4_102_444_800_000 };

/** How the tracker looks an order up: by order code, by a delivery link's code, or by a stop's link code. */
export type OnroLookup = 'code' | 'trackCode' | 'dropoff';

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An Onro order or tracking code, without spaces; tracking codes keep their case. */
export function normalizeCourierExpressMaltaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} codes are 4 to 64 letters, digits, hyphens and underscores`);
  return number;
}

/** A wording in the reply's language, Onro giving its texts by language. */
function localized(value: unknown, language: string): string {
  if (typeof value === 'string') return clean(value, 300);
  if (!isRecord(value)) return '';
  return text(value[language], 300) || text(value.en, 300) || Object.values(value).map((entry) => text(entry, 300)).find(Boolean) || '';
}

/** An event's instant: milliseconds since 1970, or an ISO time with its offset. */
function readInstant(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value) && value >= EPOCH_MS.min && value < EPOCH_MS.max) return new Date(value).toISOString();
  const raw = text(value, 40);
  const parsed = INSTANT.test(raw) ? Date.parse(raw) : Number.NaN;
  if (!Number.isFinite(parsed)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event time`);
  return new Date(parsed).toISOString();
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

const same = (value: unknown, number: string) => (typeof value === 'string' || typeof value === 'number')
  && String(value).trim().toUpperCase() === number.toUpperCase();

/**
 * The tracker's reply to one lookup, by its HTTP status: 200 with the order, or 400 with "Order not
 * found". The order must carry the code asked for, as its order code or its tracking code; a stop's
 * code is not repeated in the reply.
 */
export function parseCourierExpressMaltaReply(body: string, raw: string, httpStatus = 200, lookup: OnroLookup = 'code'): CarrierResult {
  const number = normalizeCourierExpressMaltaNumber(raw);
  const reply = parseJson(body);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (httpStatus !== 200 || (typeof reply.code === 'number' && reply.code < 0)) {
    if (reply.code === -400 && /^order not found\.?$/i.test(text(reply.message, 120))) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`, { status: httpStatus });
  }
  const data = reply.data;
  if (!isRecord(data) || !isRecord(data.order)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid order`);
  const { order } = data;
  if (lookup !== 'dropoff' && !same(order.code, number) && !same(order.trackOrderCode, number)) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another order`);
  }
  const language = text(data.language, 10) || 'en';
  const scans = data.events ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of events`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
    const description = localized(scan.orderStatusDescription, language);
    if (!description) continue;
    const time = readInstant(scan.createdAt);
    const key = JSON.stringify([time, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = onroEventStage(description);
    events.push({ time, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  // Newest first; events at the same instant keep the tracker's order.
  events.sort((a, b) => (a.time! < b.time! ? 1 : a.time! > b.time! ? -1 : 0));

  const code = text(order.status, 60);
  if (!code) throw new SchemaError(PROVIDER, `${PROVIDER} returned an order without its status`);
  const coded = onroStatusStage(code);
  const scanned = leadingScan(events, statusMap);
  // The order's status is its state; the events lead only when the status is not one Onro's tracker names.
  const stage = coded ?? (scanned?.stage as Stage | undefined);
  const latest = events[0];
  const pickup = isRecord(order.pickup) ? order.pickup : {};
  // An order can have several stops; only a single one is the parcel's.
  const stops: unknown[] = Array.isArray(order.dropoffs) ? order.dropoffs : [];
  const stop = stops.length === 1 && isRecord(stops[0]) ? stops[0] : {};
  const [sender, receiver, address] = [text(pickup.fullName, 120), text(stop.fullName, 120), text(stop.address, 300)];
  // Before the round the driver is the one who collects the parcel.
  const driver = isRecord(order.driver) && stage && ROUND.has(stage) ? order.driver : {};
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: coded ? 'carrier_map' : scanned!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: localized(order.statusDescription, language) || latest?.description || code,
    last_update: latest?.time ?? null,
    expected_delivery: null,
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...courierFields([{ name: text(driver.name, 120), phone: text(driver.phone, 40) }]),
    ...(latest ? {} : { provider_code: code, summary_only: true }),
    events,
  };
}
