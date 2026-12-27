import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { calendarDay, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { classifySeurStatus, isSeurDelay, isSeurPickupNotice } from './status.js';

/** El Corte Inglés's order number: 0010, eleven digits and the order's date and time. */
const EL_CORTE_INGLES = /^0010\d{11}20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/;

export function normalizeSeurNumber(raw: string): string {
  const number = raw.replace(/\s/g, '').toUpperCase();
  // Twenty-two digits is a sender's reference, which the lookup also finds, as
  // it finds twelve digits a provider names SEUR for, a pickup's REC reference and
  // El Corte Inglés's dated twenty-nine-digit order numbers for the orders SEUR delivers.
  if (!/^(?:\d{7}|\d{12}|\d{14}|\d{21}|\d{22}|REC\d{12})$/.test(number) && !EL_CORTE_INGLES.test(number)) {
    throw new InvalidInputError('SEUR', 'SEUR requires a seven, twelve, fourteen, twenty-one or twenty-two digit identifier, a pickup reference or an El Corte Inglés order number');
  }
  return number;
}

/**
 * A number recognition can ask about. The seven-digit expedition number is
 * reused: about a third of random ones find a recent shipment, so a hit says
 * nothing about whose parcel it is.
 */
export function normalizeSeurRecognitionNumber(raw: string): string {
  const number = normalizeSeurNumber(raw);
  if (number.length === 7) throw new InvalidInputError('SEUR', 'SEUR recognition does not ask about seven-digit expedition numbers');
  return number;
}

function field(value: unknown, limit: number): string {
  if (typeof value !== 'string' || value.length > limit) throw new SchemaError('SEUR', 'SEUR returned an invalid scan field');
  return clean(value, limit);
}

function scanTime(value: unknown): { time?: string; local_time?: string; provider_time_text?: string } {
  if (value == null || value === '') return {};
  const raw = field(value, 64);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-](\d{2}):?(\d{2}))?$/i.exec(raw);
  if (match && calendarDay(Number(match[1]), Number(match[2]), Number(match[3]))
    && Number(match[4]) < 24 && Number(match[5]) < 60 && Number(match[6]) < 60
    && (!match[8] || (Number(match[8]) < 24 && Number(match[9]) < 60))) {
    if (!match[7]) return { local_time: raw };
    // SEUR marks Spanish wall clocks with Z: DPD reports the same scans with
    // Madrid's offset. A scan names no place, and SEUR also scans in the
    // Canary Islands, so its zone is unknown. Only a numeric offset makes an instant.
    if (match[7].toUpperCase() === 'Z') return { local_time: raw.slice(0, -1) };
    const parsed = explicitOffsetTime(raw);
    if (parsed) return { time: parsed.iso };
  }
  return raw ? { provider_time_text: raw } : {};
}

/** A name or a comment SEUR gives beside its labels: words, neither a dash nor a link to a picture. */
function words(value: unknown, limit: number): string {
  const text = clean(value, limit + 1);
  return text.length <= limit && /\p{L}{2}/u.test(text) && !/^(?:https?:|data:|n\/a$)/i.test(text) ? text : '';
}

/** The delivery that says no more than that; the others say who took the parcel or where it was collected. */
const PLAIN_DELIVERY = /^EL ENVÍO ESTÁ ENTREGADO\.?$/iu;
/** Who took the parcel in the recipient's place: "EL ENVÍO HA SIDO ENTREGADO A UN VECINO.". */
const TAKEN_BY = /\bENTREGADO A (\p{L}[^.]{1,60})\.?$/iu;

/** The lookup errors SEUR's page shows as "we have not located any shipment with this identifier". */
const NOT_LOCATED: ReadonlySet<string> = new Set(['ERR_CNSPLI_000', 'ERR_CNSPLI_002', 'ERR_CNSPLI_003', 'ERR_CNSPLI_004']);

/**
 * Marks the scans of the way back to the sender, newest first as SEUR lists them. SEUR sets the return (its DEVUELTO group),
 * then its origin facility receives the parcel as on a new trip, whose scans would read as the way to the recipient. A scan
 * between the two that moves the parcel on, such as a day agreed again with a recipient who still collects it, ends the
 * return.
 */
function readWayBack(events: CarrierEvent[]): void {
  let due = false;
  let back = false;
  for (const event of [...events].reverse()) {
    if (!back) {
      if (String(event.provider_group).toUpperCase() === 'DEVUELTO') due = true;
      else if (due && event.provider_code === 'SX001') back = true;
      else if (event.stage && event.stage !== 'exception') due = false;
    }
    if (back) Object.assign(event, { provider_leg: 'return', ...(event.stage ? { stage: returnLegStage(event.stage as Stage) } : {}) });
  }
}

/** A delivery a shop's or locker's wait follows is the hand-over there, not to the recipient: the parcel is on its way to be collected. */
function readShopHandOver(events: CarrierEvent[]): void {
  let waited = false;
  for (const event of events) {
    if (event.stage === 'ready_for_pickup') waited = true;
    else if (waited && event.stage === 'delivered') event.stage = 'in_transit';
  }
}

export function parseSeur(value: unknown, raw: string): CarrierResult {
  const number = normalizeSeurNumber(raw);
  if (!isRecord(value) || !Object.hasOwn(value, 'codigo_error')) throw new SchemaError('SEUR', 'SEUR tracking response changed');
  // SEUR's page words four lookup errors alike, no shipment located under the identifier, which
  // covers absent, recent and out-of-range histories. It does not establish that the requested parcel
  // never existed. The reason marks them as an answer about the number, not an outage. At times SEUR
  // answers so for shipments it holds: the message names the code, the only sign that could tell those apart.
  const error = value.codigo_error;
  if (error != null) throw new IndeterminateError('SEUR',
    `SEUR did not locate usable shipment history${typeof error === 'string' && /^ERR_[A-Z]{1,12}_\d{3}$/.test(error) ? ` (${error})` : ''}`,
    typeof error === 'string' && NOT_LOCATED.has(error) && value.situaciones == null ? { reason: 'portal_not_found' } : {});
  if (value.identificador_busqueda !== number || typeof value.clave_envio !== 'string'
    || !value.clave_envio || value.clave_envio.length > 80) throw new SchemaError('SEUR', 'SEUR returned a different or incomplete shipment');
  if (!Array.isArray(value.situaciones)) throw new SchemaError('SEUR', 'SEUR tracking scans changed');
  if (!value.situaciones.length) throw new IndeterminateError('SEUR', 'SEUR returned empty shipment history');
  if (value.situaciones.length > 500) throw new SchemaError('SEUR', 'SEUR returned too many tracking scans');
  // A shipment of several pieces shares one history, which need not be every piece's, so it is not
  // read. The answer still names the number asked: SEUR lists it, and recognition knows it.
  if (Number.isInteger(value.num_bultos) && Number(value.num_bultos) > 1) {
    throw new IndeterminateError('SEUR', 'SEUR lists a shipment of several pieces', { reason: 'listed' });
  }
  if (value.num_bultos !== 1) throw new IndeterminateError('SEUR', 'SEUR single-piece shipment history is required');
  if (value.bultos != null && (!Array.isArray(value.bultos) || value.bultos.length > 1
    || value.bultos.some(piece => !isRecord(piece)))) {
    throw new IndeterminateError('SEUR', 'SEUR returned ambiguous parcel details');
  }
  const notes = new Map<CarrierEvent, string>();
  const events: CarrierEvent[] = value.situaciones.map(row => {
    if (!isRecord(row)) throw new SchemaError('SEUR', 'SEUR returned an invalid scan');
    const code = field(row.cod_situacion, 12);
    const group = field(row.grupo_situacion, 80);
    const label = field(row.descripcion_situacion, 500);
    if (!/^[A-Z0-9]{2,12}$/.test(code) || !group || !label) throw new SchemaError('SEUR', 'SEUR returned an incomplete scan');
    const mapped = classifySeurStatus(code, group, label);
    const shown = mapped?.status === 'delivered' && PLAIN_DELIVERY.test(label) ? 'Delivered' : label;
    const comment = words(row.comentario, 300);
    const told = comment && !label.toUpperCase().includes(comment.toUpperCase()) ? comment : '';
    const event: CarrierEvent = { description: told ? `${shown} (${told})` : shown, provider_status: label,
      provider_group: group, provider_code: code, ...(mapped ? { stage: mapped.stage } : {}), ...scanTime(row.fecha) };
    if (told) notes.set(event, told);
    return event;
  });
  readWayBack(events);
  readShopHandOver(events);
  const delay = (event: CarrierEvent) => isSeurDelay(event.provider_code!, String(event.provider_group), String(event.provider_status));
  // Oldest first: a delay notice keeps the stage of the scan before it. SEUR delays a shipment on
  // its way, so a notice with no stage before it, which may be all SEUR lists, is in transit. One after
  // the courier's round, filed that evening, ends it without a delivery: the next round has its own scan.
  // A collection booked once SEUR has the parcel, as from the SEUR Pickup point the sender left it
  // at, keeps the parcel's stage too: the parcel is no longer with the sender.
  const held = new Set<CarrierEvent>();
  let previous: string | undefined;
  for (const event of [...events].reverse()) {
    if (delay(event) && previous === 'out_for_delivery') {
      previous = 'in_transit';
      Object.assign(event, { stage: previous, stage_source: 'carrier_map' });
    } else if (delay(event)) {
      held.add(event);
      Object.assign(event, { stage: previous ?? 'in_transit', stage_source: 'none' });
    } else if (previous === 'ready_for_pickup' && isSeurPickupNotice(event.provider_code!)) {
      // The shop's or locker's notice of the parcel's coming arrival can be filed minutes after the arrival itself.
      held.add(event);
      Object.assign(event, { stage: previous, stage_source: 'none' });
    } else if (event.stage === 'registered' && previous && previous !== 'registered') {
      held.add(event);
      Object.assign(event, { stage: previous, stage_source: 'none' });
    } else previous = event.stage ?? previous;
  }
  // The official widget consumes situaciones[0]; unresolved clocks retain that position.
  // Its status is the newest scan's other than a held notice; a delay that ended a round is in transit.
  const latest = events[0]!;
  const current = events.find((event) => !held.has(event));
  const native: ClassifiedStatus | undefined = current && !delay(current)
    ? classifySeurStatus(current.provider_code!, String(current.provider_group), String(current.provider_status))
    : { status: 'in_transit', stage: 'in_transit' };
  const mapped: ClassifiedStatus | undefined = native && current?.provider_leg === 'return' ? { status: 'exception', stage: current.stage as Stage } : native;
  // The parcel's own "receptor" names who took it; the delivery's label may say it was a neighbour.
  const signer = mapped?.status === 'delivered' ? words(value.receptor, 120) || TAKEN_BY.exec(String(current?.provider_status))?.[1] : undefined;
  const receiver = isRecord(value.destinatario) ? words(value.destinatario.nombre, 160) : '';
  const sender = isRecord(value.remitente) ? words(value.remitente.nombre_contacto, 160) : '';
  // The delivery's comment says with whom or where it was left: "JOHN EXAMPLE, 2B".
  const note = mapped?.status === 'delivered' ? notes.get(current!) : undefined;
  const weight = value.peso;
  return { status: mapped?.status ?? 'unknown', ...(mapped ? { current_stage: mapped.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(mapped?.status === 'delivered' && current?.time ? { delivered_at: current.time } : {}),
    ...(typeof weight === 'number' && Number.isFinite(weight) && weight > 0 && weight <= 100_000 ? { weight_kg: weight } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}), ...(signer ? { signed_by: signer } : {}),
    ...(note ? { delivery_note: note } : {}),
    events: events.slice(0, 100) };
}
