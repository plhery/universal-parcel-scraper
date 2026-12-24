import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields, type NamedCourier } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { isDayAhead, windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { ancStage } from './status.js';

export const PROVIDER = 'ANC';
export const CARRIER = 'anc-delivers';
// A reply is a few kilobytes until delivery, when the delivered step carries the
// proof-of-delivery photos inline, some hundreds of kilobytes each.
export const ANC_MAX_BYTES = 6 * 1024 * 1024;

const NUMBER = /^A\d{8}[A-Z]{2}$/;
const MAX_STEPS = 30;
// A step's stamp, a wall clock with a space or a T and no zone.
const CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?(?:\.\d{1,6})?$/;

/** An ANC number: A, eight digits and two letters. */
export function normalizeAncNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'ANC numbers are A, eight digits and two letters');
  return number;
}

/**
 * The service's answer for a number it does not hold, HTTP 404 with a message:
 * `Delivery not found - {number}`, or a booking its depot system no longer
 * keeps. Any other 404 is not one.
 */
export function ancMissing(payload: unknown, number: string): NotFoundError | null {
  const message = isRecord(payload) && typeof payload.message === 'string' ? payload.message.trim() : '';
  const unknown = /^Delivery not found - (\S+)$/.exec(message);
  if (unknown) return normalizeTrackingNumber(unknown[1]!) === number ? new NotFoundError(PROVIDER) : null;
  if (/HUB job cannot be found|Unable to find requested booking/i.test(message)) return new NotFoundError(PROVIDER, 'ANC no longer keeps the booking');
  return null;
}

/** A stamp's wall clock to the second, or a schema error. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const wall = match ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : '';
  const date = new Date(`${wall}Z`);
  if (!match || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 19) !== wall) {
    throw new SchemaError(PROVIDER, 'ANC returned an invalid step time');
  }
  return wall;
}

// The delivered step's longer text: "Your item/s have been delivered by, <driver>, your ANC Delivery Professional.", "Delivered by <driver>."
const DRIVER = /\bdelivered by,?\s+(\p{L}[^,.<>\d]{1,79}?)\s*[,.]/iu;
// The scheduled step's: "Scheduled delivery: 6 January 2026 8:00 AM - 6:00 PM", or its day alone.
const SCHEDULED = /\bscheduled delivery:\s*(\d{1,2} [a-z]+ \d{4})(?:\s+(\d{1,2}:\d{2} [ap]m)\s*[-–]\s*(\d{1,2}:\d{2} [ap]m))?/i;

/** The name the retailer's service goes under, from the list the page picks a service from. */
function serviceOf(payload: Record<string, unknown>): string {
  const code = field(payload, 'serviceCode', 20);
  const services = isRecord(payload.options) && Array.isArray(payload.options.services) ? payload.options.services as unknown[] : [];
  const service = code ? services.find((entry) => isRecord(entry) && entry.code === code) : undefined;
  return isRecord(service) ? field(service, 'title', 120) : '';
}

interface Step { event: CarrierEvent; driver?: NamedCourier; window?: WindowEstimate }

/** The delivery day a step's text plans, with its hours when it gives them. */
function scheduled(text: string): WindowEstimate | undefined {
  const [, day, from, to] = SCHEDULED.exec(text) ?? [];
  const at = (clock?: string) => clock ? DateTime.fromFormat(`${day} ${clock.toUpperCase()}`, 'd MMMM yyyy h:mm a', { zone: 'UTC', locale: 'en-AU' }) : null;
  const [start, end] = [at(from), at(to)];
  if (start?.isValid && end?.isValid) return windowEstimate(start.toFormat('yyyy-MM-dd HH:mm'), end.toFormat('yyyy-MM-dd HH:mm'));
  const date = day ? DateTime.fromFormat(day, 'd MMMM yyyy', { zone: 'UTC', locale: 'en-AU' }) : null;
  return date?.isValid ? { expected_delivery: date.toISODate() } : undefined;
}

function stepOf(value: unknown): Step | null {
  if (!isRecord(value) || typeof value.title !== 'string') throw new SchemaError(PROVIDER, 'ANC returned an invalid step');
  const title = clean(value.title, 80);
  if (!title) throw new SchemaError(PROVIDER, 'ANC returned an invalid step');
  const stamp = typeof value.timeDateStamp === 'string' ? value.timeDateStamp.trim() : '';
  // A step without a stamp is one the delivery has not reached.
  if (!stamp) return null;
  const wall = wallClock(stamp);
  const mapped = ancStage(title);
  const worded = mapped ? null : classifyWording(title, 'pending');
  const stage = mapped ? { stage: mapped, source: 'carrier_map' } : worded!.source === 'none' ? null : worded!;
  const text = clean(value.desktopDescription, 400) || clean(value.mobileDescription, 400);
  const driver = stage?.stage === 'delivered' ? DRIVER.exec(text)?.[1] : undefined;
  const window = scheduled(text);
  return { event: { local_time: wall, description: title, ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) },
    ...(driver ? { driver: { name: driver.trim() } } : {}), ...(window ? { window } : {}) };
}

/** A text field of the reply, empty when it is missing or not text. */
function field(payload: Record<string, unknown>, key: string, maxLength: number): string {
  return typeof payload[key] === 'string' ? clean(payload[key], maxLength) : '';
}

/** The recipient's address as the page shows it: the street, then the suburb, state and postcode. */
function addressOf(payload: Record<string, unknown>): string {
  const town = ['suburb', 'state', 'postCode'].map((key) => field(payload, key, 60)).filter(Boolean).join(' ');
  return [field(payload, 'streetAddress', 200), town].filter(Boolean).join('\n');
}

/**
 * The open service's answer, `GET /deliveries/{number}`: the delivery's steps
 * in their order, each with its title and, once reached, a wall-clock stamp
 * without a zone, and the job's status. It does not repeat the number. The
 * steps' longer texts give the day and hours planned and name the driver who
 * delivered; the reply also holds the retailer's name, its service and the
 * recipient's address. The recipient's contacts and the delivery's photos are not read.
 */
export function parseAnc(payload: unknown, raw: string): CarrierResult {
  normalizeAncNumber(raw);
  if (!isRecord(payload) || !Array.isArray(payload.statuses) || payload.statuses.length > MAX_STEPS) {
    throw new SchemaError(PROVIDER, 'ANC returned an invalid delivery');
  }
  if ('message' in payload && !('jobStatus' in payload)) throw new IndeterminateError(PROVIDER, 'ANC answered with a message, not a delivery');
  // Newest first in the page's order: the steps follow the delivery, and a
  // schedule's stamp drops the seconds of the booking it shares a minute with.
  const steps = payload.statuses.map(stepOf).filter((step): step is Step => step !== null).reverse();
  const events = steps.map(({ event }) => event);
  const newest = events[0];
  if (!newest) throw new NoHistoryError(PROVIDER, 'ANC has no step for the delivery yet', { reason: 'listed' });
  const current = events.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  const job = typeof payload.jobStatus === 'string' ? payload.jobStatus.trim().toLowerCase() : '';
  const address = addressOf(payload);
  const retailer = field(payload, 'deliveryFrom', 120);
  const service = serviceOf(payload);
  const window = steps.find((step) => step.window)?.window;
  const ahead = stage !== 'delivered' && window?.expected_delivery && isDayAhead(window.expected_delivery, events, (event) => event.local_time);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source! } : {}),
    ...(/^[a-z][a-z0-9 _-]{1,39}$/.test(job) ? { provider_code: job } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time!,
    ...(ahead ? window : { expected_delivery: null }),
    ...(retailer ? { sender_name: retailer } : {}),
    ...(service ? { service_name: service } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...courierFields(steps.map((step) => step.driver)),
    events,
  };
}
