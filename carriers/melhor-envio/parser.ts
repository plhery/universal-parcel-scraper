import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { furtherAlong } from '../../core/status/progress.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import type { CarrierId } from '../../generated/catalog.js';
import { melhorEnvioRequestNumber } from './number.js';
import { MELHOR_ENVIO_FLAGS, MELHOR_ENVIO_REASONED_TITLE, melhorEnvioGoesBack, melhorEnvioStage } from './status.js';

export const PROVIDER = 'Melhor Envio';
export const MELHOR_ENVIO_MAX_BYTES = 1024 * 1024;
const MAX_TRACKERS = 20;
const MAX_EVENTS_READ = 500;
const MAX_EVENTS = 100;
// "2026-11-12T12:54:16.000Z": an instant in UTC, as the schema's DateTime is.
const INSTANT = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,6})?Z$/;
// The estimate is a day, sent as its midnight in UTC.
const DAY = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0{1,6})?Z$/;
const FLAG = /^[A-Z]{2,20}$/;
/** The couriers by the names Melhor Rastreio's script gives their trackers. A courier it adds later is left out until listed here. */
const COURIERS: Readonly<Record<string, CarrierId>> = {
  correios: 'correios-br', jadlog: 'jadlog', loggi: 'loggi', jet: 'j-and-t-br', buslog: 'buslog', azul: 'azul-cargo',
  latam: 'latam-cargo', totalexpress: 'total-express', imile: 'imile',
};
// A CDN's or firewall's page in place of the service's reply.
const BLOCKED = /_cf_chl_opt|cf-turnstile|challenge-platform|g-recaptcha|h-captcha|<title>\s*(?:Just a moment|Attention Required|Access Denied)/i;

/** An event's instant, to the second. */
function instant(value: unknown): { time: string; timestamp: number } {
  const parts = typeof value === 'string' ? INSTANT.exec(value.trim()) : null;
  const parsed = parts ? explicitOffsetTime(`${parts[1]}Z`) : null;
  if (!parsed) throw new SchemaError(PROVIDER, 'Melhor Rastreio returned an invalid event time');
  return { time: parsed.iso.replace(/\.\d+(?=Z$)/, ''), timestamp: parsed.timestamp };
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength: number): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Melhor Rastreio returned an invalid ${key}`);
  return clean(value, maxLength);
}

function flag(row: Record<string, unknown>, key: string): string {
  const value = text(row, key, 20);
  if (value && !FLAG.test(value)) throw new SchemaError(PROVIDER, `Melhor Rastreio returned an invalid ${key}`);
  return value;
}

/**
 * The courier's unit, or the town, as the tracker names it under the event: its city and state. A street
 * address with its number, which the tracker shows for some events, is not read.
 */
function place(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (!isRecord(value)) throw new SchemaError(PROVIDER, 'Melhor Rastreio returned an invalid event location');
  return [text(value, 'city', 120), text(value, 'state', 60)].filter(Boolean).join('/');
}

/** The one courier whose tracker follows the parcel beside Melhor Envio's own; none when several do. */
function courierOf(trackers: readonly unknown[]): CarrierId | undefined {
  const names = new Set(trackers.map((tracker) => isRecord(tracker) && typeof tracker.type === 'string' ? tracker.type : ''));
  names.delete('melhorenvio');
  const [name = ''] = names;
  return names.size === 1 && Object.hasOwn(COURIERS, name) ? COURIERS[name] : undefined;
}

interface Listed { event: CarrierEvent; timestamp: number; order: number }

function eventOf(row: unknown, order: number): Listed {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Melhor Rastreio returned an invalid event');
  const code = flag(row, 'flag');
  const title = text(row, 'title', 200);
  const explanation = text(row, 'description', 300);
  if (!code || !title) throw new SchemaError(PROVIDER, 'Melhor Rastreio returned an event without its flag or title');
  // The tracker shows the title, then an explanation under it, which for most events only restates it. The
  // title it gives every delivery failure leaves the reason to the explanation, so that event keeps both.
  const description = title === MELHOR_ENVIO_REASONED_TITLE && explanation ? `${title}: ${explanation}` : title;
  const { time, timestamp } = instant(row.createdAt);
  const stage = melhorEnvioStage(code, description);
  const location = place(row.location);
  return { order, timestamp, event: { time, description, provider_code: code, ...(location ? { location } : {}),
    ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
    ...(melhorEnvioGoesBack(description) ? { return_state: 'under_way' as const } : {}) } };
}

/** The first of the delivered events that end the history, past any event without a stage. */
function deliveryTime(events: readonly CarrierEvent[]): string | null {
  let at: string | null = null;
  for (const event of events) {
    if (!event.stage) continue;
    if (event.stage !== 'delivered') break;
    at = event.time!;
  }
  return at;
}

function parsed(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    if (BLOCKED.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Melhor Rastreio answered with a browser check');
    throw new SchemaError(PROVIDER, 'Melhor Rastreio returned an invalid tracking reply');
  }
}

/**
 * The reply to Melhor Rastreio's `searchParcel` mutation, which its tracker sends for a Melhor Envio code: the
 * parcel, the couriers' trackers it follows under the code, and their events, each filed under one of Melhor
 * Rastreio's flags and worded by it, with its instant in UTC. A null parcel means Melhor Rastreio holds no
 * shipment under the code. The parcel must list a tracker under the whole code asked.
 */
export function parseMelhorEnvio(body: string, raw: string): CarrierResult {
  const number = melhorEnvioRequestNumber(raw);
  const payload = parsed(body);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'Melhor Rastreio returned an unexpected tracking reply');
  if (Array.isArray(payload.errors) && payload.errors.length) {
    throw new SchemaError(PROVIDER, 'Melhor Rastreio refused the tracking query');
  }
  if (!isRecord(payload.data) || !Object.hasOwn(payload.data, 'result')) {
    throw new SchemaError(PROVIDER, 'Melhor Rastreio returned an unexpected tracking reply');
  }
  const parcel = payload.data.result;
  if (parcel === null) throw new NotFoundError(PROVIDER);
  if (!isRecord(parcel)) throw new SchemaError(PROVIDER, 'Melhor Rastreio returned an invalid parcel');
  const { trackers, trackingEvents } = parcel;
  if (!Array.isArray(trackers) || trackers.length > MAX_TRACKERS || !Array.isArray(trackingEvents)) {
    throw new SchemaError(PROVIDER, 'Melhor Rastreio returned a parcel without its trackers or events');
  }
  if (!trackers.some((tracker) => isRecord(tracker) && text(tracker, 'trackingCode', 64).toUpperCase() === number)) {
    throw new IndeterminateError(PROVIDER, 'Melhor Rastreio answered for another parcel');
  }
  if (trackingEvents.length > MAX_EVENTS_READ) throw new SchemaError(PROVIDER, 'Melhor Rastreio returned an oversized history');
  if (!trackingEvents.length) throw new NoHistoryError(PROVIDER, 'Melhor Rastreio lists the parcel but holds no event yet', { reason: 'listed' });

  const seen = new Set<string>();
  const listed = trackingEvents.map(eventOf).filter(({ event }) => {
    // The tracker copies the event that added the parcel under each of its trackers, a fraction of a second
    // apart: an event of the same second and wording is kept once.
    const identity = JSON.stringify([event.time, event.provider_code, event.description]);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
  // Newest first, as the tracker lists them; events of the same second keep the reply's order.
  listed.sort((left, right) => right.timestamp - left.timestamp || left.order - right.order);
  const events = listed.map(({ event }) => event);
  // The courier collects a parcel left at a drop-off point from the platform's distribution centre: it is on its way by then.
  let moved = false;
  for (const event of [...events].reverse()) {
    if (moved && event.stage === 'accepted') event.stage = 'in_transit';
    moved ||= furtherAlong('accepted', event.stage);
  }
  const newest = events[0]!;
  const scanned = events.find((event) => event.stage);
  // The parcel's last flag is Melhor Rastreio's word on where it is, when it ends the trip.
  const last = flag(parcel, 'lastStatus');
  const settled = last === 'DELIVERED' || last === 'RETURNED' ? MELHOR_ENVIO_FLAGS[last]! : undefined;
  // A parcel on its way back is with its sender once the flag says so, though no event does.
  const ended = last === 'RETURNED' && scanned?.return_state === 'under_way';
  const stage = (ended ? settled : scanned?.stage ?? settled) as Stage | undefined;
  const deliveredAt = stage === 'delivered' ? deliveryTime(events) : null;
  const estimate = typeof parcel.estimatedDelivery === 'string' ? DAY.exec(parcel.estimatedDelivery.trim())?.[1] : undefined;
  const store = isRecord(parcel.store) ? text(parcel.store, 'name', 120) : '';
  const finished = stage === 'delivered' || stage === 'returned';
  const courier = courierOf(trackers);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: estimate && !finished ? estimate : null,
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(store ? { sender_name: store } : {}),
    ...(courier ? { delivery_carrier: courier } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
