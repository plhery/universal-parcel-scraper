/**
 * Sharf's tracker. The tracking page at envia.holasharf.com posts `{"guide": <number>}` to
 * `saio.holascharff.com/api2/tracking/consultGuide`, which answers `status`, `message` and `data`. A
 * guide it holds gets the order (`pedido_saio`: its guide number `codigo` and creation time
 * `fechaCreacion`, with the sender's and recipient's contacts and addresses), the workflow states
 * (`workflow_saio`: a state code `estado`, `fecha` DD/MM/YYYY, `hora` HH:MM and delivery photos), the
 * incident list (`sinamet_data.Tracking.ListaTrackingIncidencia`: `Descripcion`, `Fecha`, `Hora`) and the
 * delivery estimate. A guide it does not hold gets HTTP 404 and "No se encontró el pedido".
 *
 * The page shows each row at its date and hour unchanged, Lima's wall clock, so a row's time is kept as
 * a wall clock. The order's motives and the photos are never read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { readReturnLeg } from '../../core/status/returnLeg.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { AT_PICKUP_POINT, CREATED, DROP_OFF, INCIDENTS, sharfReturning, sharfStage, sharfWording, statusMap } from './status.js';

export const PROVIDER = 'Sharf';
export const SHARF_MAX_BYTES = 1024 * 1024;
/** The tracker's message for a guide it does not hold, with HTTP 404. */
export const SHARF_NOT_FOUND = 'No se encontró el pedido';
const MAX_EVENTS = 300;
// The page takes up to fourteen characters and gives no layout: letters, digits and inner hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{2,12}[A-Z0-9]$/;
// The page reads a code opening with INV as an event invitation and never sends it to the guide lookup.
const INVITATION = /^INV/;
// "14/03/2026" and "10:32", as the page splits them; seconds are allowed.
const DAY = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const HOUR = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
// The order's creation time, which the page reads with Date: an ISO time with or without its offset.
const ISO = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// Stages that do not move the parcel on from its origin: an EAG after them is still the origin Punto Sharf's.
const STILL: ReadonlySet<Stage> = new Set(['registered', 'exception']);

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const invalid = (message: string): never => { throw new SchemaError(PROVIDER, `${PROVIDER} returned ${message}`); };

/** A Sharf guide number, upper case and without spaces, as the tracking page takes it. */
export function normalizeSharfNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} guide numbers are 4 to 14 letters and digits`);
  if (INVITATION.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} reads a code opening with INV as an invitation, not a guide`);
  return number;
}

/** Whether a reply is the tracker's own answer for a guide it does not hold. */
export function isSharfNotFound(body: string): boolean {
  try {
    const reply: unknown = JSON.parse(body.replace(/^\uFEFF/, ''));
    return isRecord(reply) && reply.status === 404 && clean(reply.message, 100) === SHARF_NOT_FOUND;
  } catch {
    return false;
  }
}

/** A row's date and hour as a wall clock, checked as a real date and time. */
function wallClock(date: unknown, hour: unknown): string {
  const day = DAY.exec(text(date, 20));
  const time = HOUR.exec(text(hour, 20));
  const calendar = day ? calendarDay(Number(day[3]), Number(day[2]), Number(day[1])) : null;
  if (!calendar || !time || Number(time[1]) > 23 || Number(time[2]) > 59 || Number(time[3] ?? 0) > 59) return invalid('an invalid row time');
  return `${calendar}T${time[1]!.padStart(2, '0')}:${time[2]}:${time[3] ?? '00'}`;
}

/** The order's creation time: an instant when it states its offset, else a wall clock; nothing when it is not a time. */
function creation(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = ISO.exec(text(value, 40));
  if (!match) return null;
  const calendar = calendarDay(Number(match[1]), Number(match[2]), Number(match[3]));
  if (!calendar || Number(match[4]) > 23 || Number(match[5]) > 59) return null;
  const wall = `${calendar}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return { local_time: wall };
  const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

/** The phrase the script finds in an incident row, after dropping the acute accents it strips; null for a row it does not show. */
function incident(description: string): string | null {
  const plain = description.toUpperCase().normalize('NFD').replace(/\u0301/g, '').normalize('NFC');
  return INCIDENTS.find((phrase) => plain.includes(phrase)) ?? null;
}

interface Row { local_time: string; description: string; code?: string }

/** The workflow states and the incident rows the page merges, each at its wall clock. */
function rowsOf(data: Record<string, unknown>): Row[] {
  const workflow = data.workflow_saio ?? [];
  const tracking = isRecord(data.sinamet_data) && isRecord(data.sinamet_data.Tracking) ? data.sinamet_data.Tracking.ListaTrackingIncidencia ?? [] : [];
  if (!Array.isArray(workflow) || !Array.isArray(tracking)) return invalid('an invalid list of rows');
  if (workflow.length + tracking.length > MAX_EVENTS) return invalid('too many rows');
  const rows: Row[] = [];
  for (const state of workflow) {
    if (!isRecord(state)) return invalid('an invalid workflow state');
    const code = text(state.estado, 40).toUpperCase();
    if (!code) return invalid('a workflow state without its code');
    // A state the script does not name keeps its code as its wording.
    rows.push({ local_time: wallClock(state.fecha, state.hora), description: sharfWording(code) ?? code, code });
  }
  for (const row of tracking) {
    if (!isRecord(row)) return invalid('an invalid incident row');
    const phrase = incident(text(row.Descripcion, 300));
    // The page shows only the rows it recognizes; the others can name the person who received the parcel.
    if (phrase) rows.push({ local_time: wallClock(row.Fecha, row.Hora), description: phrase });
  }
  return rows;
}

const placed = (street: unknown, district: unknown): string =>
  [text(street, 300), isRecord(district) ? text(district.descripcion, 100) : ''].filter(Boolean).join('\n');

/**
 * The order's ends (`detallePedido`), as the page's script reads them: `orden` 1 sends ("Envía"), 2 receives
 * ("Recibe") and 3 is the Punto Sharf of a second attempt. The sender's address is not read. A Punto Sharf that
 * stands in for the recipient's address is where the parcel is collected: named once it waits there or was handed over.
 */
function parties(order: Record<string, unknown>, stage: Stage | undefined): Pick<CarrierResult, 'sender_name' | 'receiver_name' | 'receiver_address' | 'pickup_point'> {
  const ends = Array.isArray(order.detallePedido) ? order.detallePedido.filter(isRecord) : [];
  const [from, to, second] = [1, 2, 3].map((place) => ends.find((end) => end.orden === place));
  const sender = text(from?.contacto, 200);
  const recipient = text(to?.contacto, 200);
  const address = to && !to.puntoScharff ? placed(to.direccion, to.distrito) : '';
  const last = second ?? to;
  const shop = (stage === 'ready_for_pickup' || stage === 'delivered') && last && isRecord(last.puntoScharff) ? last.puntoScharff : {};
  const name = text(shop.nombre, 200);
  return {
    ...(sender ? { sender_name: sender } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(name ? { pickup_point: [name, placed(shop.direccion, last!.distrito)].filter(Boolean).join('\n') } : {}),
  };
}

/**
 * The reply for one guide: its rows newest first, staged by the script's reading of each state, with
 * EAG read as the drop-off at the origin Punto Sharf until the parcel moves and as its arrival at the
 * destination one after.
 */
export function parseSharfReply(body: string, raw: string): CarrierResult {
  const number = normalizeSharfNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    return invalid('a reply that is not JSON');
  }
  if (!isRecord(reply)) return invalid('an invalid reply');
  if (isSharfNotFound(body)) throw new NotFoundError(PROVIDER, `${PROVIDER} holds no order under this guide`);
  if (reply.error === true || (reply.status !== undefined && reply.status !== 200)) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  const data = reply.data;
  if (!isRecord(data) || !isRecord(data.pedido_saio)) return invalid('a reply without the order');
  const order = data.pedido_saio;
  const guide = text(order.codigo, 40).toUpperCase().replace(/[\s-]+/g, '');
  if (!guide) return invalid('an order without its guide number');
  if (guide !== number.replace(/-/g, '')) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another guide`);

  // Oldest first, as the page sorts them; the reply's order breaks ties.
  const rows = rowsOf(data).map((row, index) => ({ row, index }))
    .sort((a, b) => (a.row.local_time < b.row.local_time ? -1 : a.row.local_time > b.row.local_time ? 1 : a.index - b.index))
    .map(({ row }) => row);
  const created = creation(order.fechaCreacion);
  const seen = new Set<string>();
  const events: CarrierEvent[] = created ? [{ ...created, description: CREATED, stage: 'registered', stage_source: 'carrier_map' }] : [];
  let moved = false;
  for (const row of rows) {
    const description = row.code === 'EAG' ? (moved ? AT_PICKUP_POINT : DROP_OFF) : row.description;
    const key = JSON.stringify([row.local_time, row.code ?? '', description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const stage = sharfStage(row.code ?? null, description);
    // A drop-off at the origin Punto Sharf (RES, or EAG before the parcel moves) is no movement.
    if (stage && !STILL.has(stage) && description !== DROP_OFF) moved = true;
    events.push({ local_time: row.local_time, description, ...(row.code ? { provider_code: row.code } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
      ...(row.code && sharfReturning(row.code) ? { return_state: 'under_way' as const } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the order without a row`, { reason: 'listed' });

  events.reverse();
  // The rows after the parcel left for its origin are its way back, and a delivery there is the sender's.
  readReturnLeg(events, (event) => event.return_state === 'under_way');
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...unreadEstimates({ 'data.entrega_estimada': data.entrega_estimada }),
    ...parties(order, stage),
    events,
  };
}
