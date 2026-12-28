import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { ocasaSendsBack, ocasaStage, ocasaStateName } from './status.js';

export const PROVIDER = 'OCASA';
// A long history is a few kB of JSON.
export const OCASA_MAX_BYTES = 512 * 1024;
// Letters and digits with at least one digit, as the tracker's layouts are:
// eleven or eighteen digits, or three letters and ten characters.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{10,20}$/;
// A package of a Mercado Libre shipment, and the eleven digits of the shipment, which the tracker shows it under.
const PACKAGE = /^EC[23][A-Z]{2,4}\d{6,8}$/;
const SHIPMENT = /^\d{11}$/;
const MAX_ROWS = 300;
const MAX_EVENTS = 100;

/** An OCASA number in capitals, as the tracker shows it; anything else is not one OCASA issues. */
export function normalizeOcasaNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'OCASA numbers are ten to twenty letters and digits');
  return number;
}

// The delivery sentence names whoever took the parcel: "Entregamos el envio a … Gracias …".
const DELIVERED = /^(?:Entregamos el env[ií]o|Shipment has been delivered)\b/i;
const HANDED_TO = /^(?:Entregamos el env[ií]o a|Shipment has been delivered to)\s+(.+?)\.?(?:\s+(?:Gracias por utilizar|Thank you for choosing)\b.*)?$/i;
const THANKS = /\b(?:Gracias por utilizar|Thank you for choosing)\b.*$/i;
// A clause naming who received or signed, or an ID, to the end of the sentence.
// A parcel "para ser recibido por la sucursal" is on its way to a branch.
const RECEIVER = /\s*[,;:\-–]?\s*(?<![\p{L}])(?:recibi[óo]|(?<!\bser )recibid[oa] por|firm[óo]|firmad[oa] por|D\.?N\.?I\.?|documento)(?![\p{L}])[\s\S]*$/iu;
// An ID number and the word that introduces it.
const ID = /\s*[,;:\-–]?\s*(?<![\p{L}])(?:D\.?N\.?I\.?|documento)(?![\p{L}])[\s:#°º.n]*\+?\d(?:[\s().-]{0,2}\d)*/giu;
// A run of seven or more digits, as phone and ID numbers are written.
const DIGITS = /\+?\d(?:[\s().-]{0,2}\d){6,}/g;
// The centre a sentence names in brackets after "OCASA": the same for every
// shipment wherever it goes, so it is no place.
const CENTRE = /\s*\([^()]*\)(?=\s*(?:[,.]|$|responsable\b))/giu;

/** The hours of the round a sentence announces for its own day. */
const HOURS = /\ben el rango horario de (\d{1,2}) a (\d{1,2}) horas\b/i;

function tidy(text: string): string {
  return clean(text.replace(/\s+([,;:.])/g, '$1'), 300).replace(/^[\s,;:.\-–]+/, '');
}

/**
 * An event's sentence without phone and ID numbers or the bracketed centre of
 * a distribution centre's sentence. Who received or signed for the parcel stays.
 */
export function ocasaWording(sentence: string): string {
  let text = clean(sentence, 400).replace(ID, '').replace(DIGITS, '');
  if (/centro de distribuci[óo]n/i.test(text)) text = text.replace(CENTRE, '');
  return tidy(text);
}

/** The wording the stage is read from: a sentence without the person a delivery was handed to or a receiver's clause. */
function activityOf(description: string): string {
  let text = description;
  if (DELIVERED.test(text)) {
    const thanks = THANKS.exec(text)?.[0];
    text = `${text.match(DELIVERED)![0]}.${thanks ? ` ${thanks}` : ''}`;
  }
  return tidy(text.replace(RECEIVER, '')) || description;
}

/** Argentine wall time, to the second. No offset comes with it and none is assigned. */
function wallClock(value: unknown): string {
  const at = DateTime.fromFormat(clean(value, 40), 'dd/MM/yyyy HH:mm:ss', { zone: 'UTC' });
  if (!at.isValid) throw new SchemaError(PROVIDER, 'OCASA returned an invalid event time');
  return at.toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

function list(value: unknown): JsonObject[] {
  const rows = value ?? [];
  if (!Array.isArray(rows) || !rows.every(isRecord)) throw new SchemaError(PROVIDER, 'OCASA event layout changed');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'OCASA returned an oversized history');
  return rows;
}

/** The slot of a round under way: "2026-09-01 09:00–18:00". */
function slotOf(round: CarrierEvent): string | null {
  const [, from, to] = HOURS.exec(round.description!) ?? [];
  return from && to && Number(from) < Number(to) && Number(to) < 24
    ? `${round.local_time!.slice(0, 10)} ${from.padStart(2, '0')}:00–${to.padStart(2, '0')}:00` : null;
}

type Row = { clock: unknown; heading: string; sentence: string; state: string; motive: string };

const codeOf = (row: JsonObject) => ({ state: clean(row.estado, 16).toUpperCase(), motive: clean(row.motivo, 16).toUpperCase() });

/** The events the page lists, newest first: its detail, or the milestones it shows when there is none. */
function rowsOf(data: JsonObject): Row[] {
  const detail = list(data.detalle).map((row) => ({ clock: row.fecha_hora, heading: clean(row.descripcion_Corta, 200),
    sentence: clean(row.descripcion, 400), ...codeOf(row) }));
  if (detail.length) return detail;
  return list(data.lineaTiempo).sort((a, b) => Number(b.paso) - Number(a.paso)).map((row) => {
    const code = codeOf(row);
    return { clock: row.fecha_Hora, heading: ocasaStateName(code.state), sentence: clean(row.descripcion, 400), ...code };
  });
}

/**
 * The reply of `api/tracking/search` for one number: `cabecera`, with the
 * number, the sender, the recipient and the address, and `detalle`, the
 * events. A number OCASA does not hold comes back alone in an otherwise empty
 * reply. A package's reply names its Mercado Libre shipment instead, and is
 * bound to the package by the request the browser service captured it from. Of a
 * swap, only the delivery is read: `detalleDevolucion` is the collection of the
 * old article, another shipment.
 */
export function parseOcasa(data: unknown, raw: string): CarrierResult {
  const number = normalizeOcasaNumber(raw);
  if (!isRecord(data) || !isRecord(data.cabecera) || !('detalle' in data)) throw new SchemaError(PROVIDER, 'OCASA did not return a tracking reply');
  const header = data.cabecera;
  const named = normalizeTrackingNumber(clean(header.nroSeguimiento, 80)).toUpperCase();
  if (named !== number && !(PACKAGE.test(number) && SHIPMENT.test(named))) {
    throw new IndeterminateError(PROVIDER, 'OCASA answered for another number');
  }
  const sender = clean(header.remitente, 200);
  const recipient = clean(header.destinatario, 200);
  const address = clean(header.domicilio_Destino, 400);
  const rows = rowsOf(data);
  if (!rows.length) {
    // A shipment the header describes exists, even without an event yet, and so does a package it names the shipment of.
    if (named !== number || sender || recipient || address || clean(header.estado, 16)) throw new NoHistoryError(PROVIDER);
    throw new NotFoundError(PROVIDER);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  let returning = false;
  // Oldest first, so a scan knows whether the parcel had already turned back.
  for (const row of rows.reverse()) {
    const description = ocasaWording(row.sentence) || ocasaWording(row.heading);
    if (!description) throw new SchemaError(PROVIDER, 'OCASA returned an event without wording');
    // A motive of "0" is none.
    const code = [row.state, ...(row.motive === '0' ? [] : [row.motive])].filter(Boolean).join('/');
    const event: CarrierEvent = { local_time: wallClock(row.clock), description, ...(code ? { provider_code: code } : {}) };
    const identity = JSON.stringify(event);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const activity = activityOf(description);
    returning ||= ocasaSendsBack(activity, row.heading);
    const staged = ocasaStage(activity, row.heading, code || null);
    if (staged) Object.assign(event, { stage: returning ? returnLegStage(staged.stage) : staged.stage, stage_source: staged.source });
    if (returning) event.provider_leg = 'return';
    events.unshift(event);
  }

  const newest = events[0]!;
  const scanned = events.find((event) => event.stage);
  const stage = scanned?.stage as Stage | undefined;
  const signatory = stage === 'delivered'
    ? ocasaWording(clean(header.receptor, 200)) || clean(HANDED_TO.exec(scanned!.description!)?.[1], 200) : '';
  // The address ends with its country's name.
  const country = countryCode(address.split(' - ').at(-1));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: scanned!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time,
    ...(named !== number ? { canonical_tracking_number: named } : {}),
    expected_delivery: stage === 'out_for_delivery' ? slotOf(scanned!) : null,
    ...(sender ? { sender_name: sender } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(signatory ? { signed_by: signatory } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
