/**
 * Credifin's tracker. The tracking page at credifin.com.ar/seguimiento asks
 * `thegroup.credifin.com.ar/public/api/guia/{number}` for the shipment (`guia_info`: its tracking code, its
 * packages' labels, and the sender's and recipient's names and addresses), then
 * `/seguimiento/{label}` for one package's events (`tracking`: `fecha`, `descripcion`, `estado`, `ubicacion`, `latitud`, `longitud`)
 * and its delivery record (`entrega`: `fecha`, and `recibe`, who took it). An unknown number gets HTTP 404 and "No encontramos tu envío".
 *
 * The page appends a Z to a time that has none and shows its UTC clock, so it shows the digits as they come:
 * a scan's time is a wall clock, with or without the Z.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { eventPoint, type CarrierEvent, type CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { credifinStage, statusMap } from './status.js';

export const PROVIDER = 'Credifin';
export const CREDIFIN_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// Tracking codes are eighteen digits and package labels fifteen; the page takes any run of digits.
const NUMBER = /^\d{8,24}$/;
// "2025-04-16T09:46:07.23Z" or "2025-04-16T09:46:07", with or without seconds, fractions and the Z.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?Z?$/;
const MISSING = /no encontramos tu env[ií]o/i;
// What the receiver's field says when it names nobody.
const NOBODY = /^(?:\P{L}*|n\/?a|null|cliente|destinatario|titular)$/iu;
// "En Sucursal Origen Posadas.", "En Centro de Distribución Nodo Rosario.": the parcel is scanned at a branch or a hub.
const AT_FACILITY = /^En (?:Sucursal|Centro de Distribuci[oó]n)\b/i;
/** The page's line for the delivery record, without the receiver's name it adds after "recibido". */
export const DELIVERED_WORDING = 'Tu envío fue recibido. ¡Gracias por elegirnos!';

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max)
  : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : '');

/** A Credifin tracking code or package label: its digits, without spaces or dashes. */
export function normalizeCredifinNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 8 to 24 digits`);
  return number;
}

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/** Whether the reply is the tracker's answer for a number it does not hold. */
export function isCredifinMissing(body: string): boolean {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    return false;
  }
  return isRecord(reply) && reply.status === 'error' && MISSING.test(text(reply.message, 200));
}

/**
 * The label of the package to follow: the one asked for, else the shipment's first, as the page picks it.
 * The shipment must name the number as its tracking code or as one of its packages' labels.
 */
export function parseCredifinShipment(body: string, raw: string): string {
  const number = normalizeCredifinNumber(raw);
  const reply = json(body);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.status !== 'success') {
    if (isCredifinMissing(body)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  const shipment = isRecord(reply.data) ? reply.data.guia_info : undefined;
  if (!isRecord(shipment)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  const packages = shipment.guias_detalles_bulto ?? [];
  if (!Array.isArray(packages)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of packages`);
  const labels = packages.map((item) => {
    const label = isRecord(item) ? text(item.etiqueta, 40) : '';
    if (!label) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid package`);
    return label;
  });
  if (text(shipment.codigo_seguimiento, 40) !== number && !labels.includes(number)) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  const label = labels.includes(number) ? number : labels[0];
  if (!label) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  return label;
}

/** The sender's name and the recipient's name and address, which the shipment's reply names. */
export function credifinParties(body: string): Pick<CarrierResult, 'sender_name' | 'receiver_name' | 'receiver_address'> {
  const reply = json(body);
  const shipment = isRecord(reply) && isRecord(reply.data) && isRecord(reply.data.guia_info) ? reply.data.guia_info : {};
  const sender = text(shipment.onombre, 120);
  const recipient = text(shipment.dnombre, 120);
  const address = text(shipment.ddomicilio, 300);
  return {
    ...(sender ? { sender_name: sender } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: address } : {}),
  };
}

/** A scan's time as a wall clock, checked as a real date and time. */
function readClock(value: unknown): string | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** One package's events newest first, staged by Credifin's wording, and its delivery record. */
export function parseCredifinEvents(body: string, label: string): CarrierResult {
  const reply = json(body);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.status !== 'success') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the history lookup`);
  if (!isRecord(reply.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const scans = reply.data.tracking ?? [];
  const delivery = reply.data.entrega ?? null;
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of events`);
  if (delivery !== null && !isRecord(delivery)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid delivery record`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const add = (event: CarrierEvent) => {
    const key = JSON.stringify([event.local_time, event.description, event.location]);
    if (seen.has(key)) return;
    seen.add(key);
    events.push(event);
  };
  if (delivery) {
    const when = readClock(delivery.fecha);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid delivery time`);
    add({ local_time: when, description: DELIVERED_WORDING, stage: 'delivered', stage_source: 'carrier_map' });
  }
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
    const owner = text(scan.etiqueta, 40);
    if (owner && owner !== label) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another package`);
    const state = text(scan.estado, 120);
    const description = text(scan.descripcion, 300) || state;
    if (!description) continue;
    const when = readClock(scan.fecha);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event time`);
    const location = text(scan.ubicacion, 160);
    // Where the scan was made. Only a branch's or a hub's is kept: a scan on the round could be at the recipient's door.
    const point = location && AT_FACILITY.test(description) ? eventPoint(scan.latitud, scan.longitud) : null;
    const staged = credifinStage(description, state);
    add({ local_time: when, description, ...(location ? { location } : {}), ...(point ? { point } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, as the tracker lists them; the reply's own order breaks ties.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const signer = delivery && stage === 'delivered' ? text(delivery.recibe, 120) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(NOBODY.test(signer) ? {} : { signed_by: signer }),
    events,
  };
}
