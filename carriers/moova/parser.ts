/**
 * Moova's tracker. The recipient's tracking page at dashboard.moova.io/external asks Moova's guest service,
 * `api-prod.moova.io/guest/shippings/{id}`, for the shipment by its id alone. It answers the shipment: its id,
 * its status code (`status`), when it was created (`created_at`), whether it is a return pickup (`shipping_type`)
 * and its status history (`status_history`: a code, a time and, for an incidence, `details.reason`), then the
 * recipient (`to_contact`, `address_to`, `to_extra`), the company that sends it and its courier. A delivery's row
 * names who took it (`details.receiver_first_name`, `receiver_last_name`). An id Moova does not hold gets HTTP 404
 * and a message naming it: "No se encontró el envío ID: …".
 *
 * The page reads every time as UTC (`moment.utc`) and shows it on the destination country's clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Moova';
// A shipment's reply is a few kilobytes.
export const MOOVA_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// The shipment id is a UUID, written with or without its hyphens.
const UUID = /^[0-9a-f]{32}$/;
// "2024-04-12 20:26:51", in UTC.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/;
// The service's answer for an id it does not hold.
const MISSING = /^No se encontr[oó] el env[ií]o ID:\s*(\S+)\s*$/u;
const CODE = /^[A-Z_]{2,30}$/;
const REASON = /^[a-z_]{2,40}$/;

/** The page's Spanish label for each status code, and the stage it gives it, as statuses.json records them. */
const CODES: ReadonlyMap<string, { wording: string; stage: Stage }> = new Map(statuses.entries
  .map((entry) => [entry.code, { wording: entry.wording, stage: entry.stage as Stage }]));
/** The page's label for the shipment's creation on a return pickup, instead of waiting for the package. */
const REVERSE_DRAFT = 'Creado en el sistema';
/** The page's Spanish labels for an incidence's reason. */
const REASONS: ReadonlyMap<string, string> = new Map([
  ['error', 'Tomado por error'],
  ['technical_issue', 'Problema con el vehículo'],
  ['absent_client', 'Cliente ausente'],
  ['incorrect_address', 'Dirección errónea'],
  ['unavailable_product', 'Producto no disponible'],
  ['unrecognized', 'Envío no aceptado'],
  ['wrong_size', 'Tamaño de paquete erróneo'],
  ['rejected', 'Envío no esperado'],
]);
/** The reasons the page counts as a visit: the courier came and nobody was there to hand the parcel to. */
const VISITS: ReadonlySet<string> = new Set(['absent_client', 'absent_recipient']);

/** Moova's status codes, read by statuses.json; an incidence's stage depends on its reason. */
export const statusMap: CarrierStatusMap = { stage: (code) => (code ? CODES.get(code)?.stage : undefined), gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const named = (record: unknown, key: string, max = 120) => (isRecord(record) ? text(record[key], max) : '');
// The stages of a parcel on its way to the recipient, whose courier is the one who comes.
const ON_ROUND: ReadonlySet<string | undefined> = new Set(['out_for_delivery', 'failed_attempt', 'delivered']);

/** A Moova shipment id: a UUID in lower case with its hyphens, as the tracking page asks for it. */
export function normalizeMoovaId(raw: string): string {
  const hex = typeof raw === 'string' && raw.length <= 64 ? raw.toLowerCase().replace(/[\s-]+/gu, '') : '';
  if (!UUID.test(hex)) throw new InvalidInputError(PROVIDER, `${PROVIDER} shipment ids are UUIDs`);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A time the service writes in UTC, checked as a real date and time. */
function instant(value: unknown): string | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || minute > 59 || second > 59) return null;
  return date.toISOString();
}

/** The stage and the page's wording of a status code, with an incidence's reason. */
function reading(code: string, reason: string, reverse: boolean): { description: string; stage?: Stage } {
  const known = CODES.get(code);
  if (!known) return { description: code };
  if (code === 'DRAFT' && reverse) return { description: REVERSE_DRAFT, stage: known.stage };
  if (code !== 'INCIDENCE' || !reason) return { description: known.wording, stage: known.stage };
  const label = REASONS.get(reason);
  return { description: label ? `${known.wording}: ${label}` : known.wording, stage: VISITS.has(reason) ? 'failed_attempt' : known.stage };
}

/** The service's 404 answer: not found when it names the id asked for, else a moved or refused route. */
function readMissing(body: string, id: string): never {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: 404 });
  }
  const named = isRecord(reply) && reply.status === 'error' ? MISSING.exec(text(reply.message, 200))?.[1] : undefined;
  if (!named) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: 404 });
  if (named.toLowerCase() !== id) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);
  throw new NotFoundError(PROVIDER);
}

/**
 * The reply for one shipment id, HTTP 200 or 404: the status history newest first, each row staged by its
 * code, and the shipment's stage by its own status code.
 */
export function parseMoovaReply(body: string, raw: string, httpStatus = 200): CarrierResult {
  const id = normalizeMoovaId(raw);
  if (httpStatus === 404) readMissing(body, id);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.status === 'error') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (typeof reply.id !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned a shipment without its id`);
  if (reply.id.trim().toLowerCase() !== id) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);
  const rows = reply.status_history ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status history`);
  const reverse = isRecord(reply.shipping_type) && reply.shipping_type.name === 'reverse';

  const seen = new Set<string>();
  let signer = '';
  const listed: { event: CarrierEvent; order: number }[] = [];
  rows.forEach((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status row`);
    const code = text(row.status, 40).toUpperCase();
    if (!CODE.test(code)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status code`);
    const time = instant(row.created_at);
    if (!time) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
    const reason = named(row.details, 'reason', 60);
    if (code === 'DELIVERED') signer ||= [named(row.details, 'receiver_first_name'), named(row.details, 'receiver_last_name')].filter(Boolean).join(' ');
    const key = JSON.stringify([code, time, reason]);
    if (seen.has(key)) return;
    seen.add(key);
    const { description, stage } = reading(code, REASON.test(reason) ? reason : '', reverse);
    // Rows the service wrote in the same second keep its order, newest first, by their ids.
    const order = typeof row.id === 'number' && Number.isSafeInteger(row.id) ? row.id : -index;
    listed.push({ event: { time, description, provider_code: code, ...(stage ? { stage, stage_source: 'carrier_map' } : {}) }, order });
  });
  // The page lists the shipment's creation as waiting for the package when no row says so.
  const created = instant(reply.created_at);
  if (created && !listed.some(({ event }) => event.provider_code === 'DRAFT')) {
    const { description, stage } = reading('DRAFT', '', reverse);
    listed.push({ event: { time: created, description, provider_code: 'DRAFT', stage: stage!, stage_source: 'carrier_map' }, order: Number.MIN_SAFE_INTEGER });
  }
  if (!listed.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  listed.sort((a, b) => (a.event.time! < b.event.time! ? 1 : a.event.time! > b.event.time! ? -1 : b.order - a.order));
  const history = listed.map(({ event }) => event);
  const latest = history[0]!;
  const code = text(reply.status, 40).toUpperCase();
  const own = code === latest.provider_code ? latest.stage as Stage | undefined : CODES.get(code)?.stage;
  const lead = leadingScan(history, statusMap);
  const stage = own ?? (lead?.stage as Stage | undefined);
  // A return pickup goes from the page's visitor to the company, so its destination is no recipient's.
  const forward: JsonObject = reverse ? {} : reply;
  const recipient = text(forward.to_contact, 120);
  const address = named(forward.address_to, 'formatted_address', 250);
  const extra = text(forward.to_extra, 120);
  const country = countryCode(forward.to_country_iso_code);
  const sender = named(forward.company, 'name');
  const courier = ON_ROUND.has(stage) ? named(forward.courier, 'name') : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: own ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    ...(sender ? { sender_name: sender } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: extra ? `${address} (${extra})` : address } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(courier ? { courier_name: courier } : {}),
    ...(!reverse && stage === 'delivered' && signer ? { signed_by: signer } : {}),
    events: history,
  };
}
