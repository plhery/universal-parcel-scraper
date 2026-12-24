/**
 * Andesmar Cargas's tracking page asks two ASP.NET services. `SeguimientoOnline` takes the guide
 * as branch, number and letter ("5308-2371963-R") and returns its row: the guide, its id, its
 * current state, service, delivery mode and issue time. `GuiaDetalleHistorico` takes the letter,
 * number and branch and returns the guide's history, each row with a wall clock, a state code
 * and wording, and the locality and province. Both wrap their JSON as a string in `d`.
 *
 * A guide the search does not find gets HTTP 500 with ASP.NET's generic "Error al procesar la
 * solicitud.", the reply an outage gets too, so it proves nothing.
 *
 * The search row names the recipient and the town the guide goes to, and the invoice, which is not
 * read; nor are the street and the phone number of the history rows.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError, IndeterminateError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type ClassifiedWording } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { andesmarStage } from './status.js';

export const PROVIDER = 'Andesmar Cargas';
export const ANDESMAR_MAX_BYTES = 256 * 1024;
/** What ASP.NET answers, with HTTP 500, for a guide the search does not find, as for any failure. */
export const FAILED_MESSAGE = 'Error al procesar la solicitud.';
// A guide is a letter, a four-digit branch and a number, written with the letter first or last.
const LETTER_FIRST = /^([A-Z])(\d{4})(\d{1,12})$/;
const LETTER_LAST = /^(\d{4})(\d{1,12})([A-Z])$/;
const MAX_ROWS = 200;
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?$/;
// A state that opens with this delay notice is one the page shows as "En viaje".
const DELAYED = 'Nuestro servicio actual se encuentra con algunas demoras';

/** A guide's parts, as the services take them. */
export interface AndesmarGuide { branch: string; number: string; letter: string }

/** The guide as the search writes it: branch, number and letter. */
export const guideText = (guide: AndesmarGuide) => `${guide.branch}-${guide.number}-${guide.letter}`;

/** An Andesmar Cargas guide, read with its letter first or last, with or without separators. */
export function normalizeAndesmarGuide(raw: string): AndesmarGuide {
  const value = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  const first = LETTER_FIRST.exec(value);
  if (first) return { letter: first[1]!, branch: first[2]!, number: first[3]! };
  const last = LETTER_LAST.exec(value);
  if (last) return { branch: last[1]!, number: last[2]!, letter: last[3]! };
  throw new InvalidInputError(PROVIDER, `${PROVIDER} guides are a letter, a four-digit branch and a number`);
}

function invalid(message: string): never {
  throw new SchemaError(PROVIDER, message);
}

/** The table a service wraps as a string in `d`. */
export function andesmarTable(body: string, what: string): unknown[] {
  let data: unknown;
  try {
    data = JSON.parse(body) as unknown;
  } catch {
    return invalid(`${PROVIDER} returned malformed ${what}`);
  }
  if (!isRecord(data) || typeof data.d !== 'string') invalid(`${PROVIDER} returned an invalid ${what}`);
  let inner: unknown;
  try {
    inner = JSON.parse(data.d) as unknown;
  } catch {
    return invalid(`${PROVIDER} returned malformed ${what}`);
  }
  const table = isRecord(inner) ? inner.Table ?? inner.GuiasCliente ?? [] : null;
  if (!Array.isArray(table) || table.length > MAX_ROWS) invalid(`${PROVIDER} returned an invalid ${what}`);
  return table;
}

/** Whether a failed reply is ASP.NET's generic one, which the search gives a guide it does not find. */
export function isGenericFailure(body: string): boolean {
  try {
    const data = JSON.parse(body) as unknown;
    return isRecord(data) && data.Message === FAILED_MESSAGE;
  } catch {
    return false;
  }
}

function wallClock(value: unknown): string | null {
  const parts = WALL_CLOCK.exec(clean(value, 40));
  return parts ? parts[1]! : null;
}

/** The search's row for the whole guide: its parts as the search writes them, its id, current state, service, recipient, destination and issue time. */
export interface AndesmarGuideRow { guide: AndesmarGuide; id: number; state: string; service: string; recipient: string; destination: string; issued: string | null }

/** A guide the search writes, as branch, number and letter. */
function writtenGuide(value: unknown): AndesmarGuide | null {
  const parts = /^(\d{1,4})-(\d{1,12})-([A-Z])$/.exec(clean(value, 40).toUpperCase());
  return parts ? { branch: parts[1]!, number: parts[2]!, letter: parts[3]! } : null;
}

const sameGuide = (a: AndesmarGuide, b: AndesmarGuide) =>
  a.letter === b.letter && Number(a.branch) === Number(b.branch) && Number(a.number) === Number(b.number);

/** The guide's current state as the page shows it, without the HTML the services write into some states. */
function currentState(value: unknown): string {
  const state = clean((typeof value === 'string' ? value : '').replace(/<[^>]*>/g, ''), 400);
  return state.startsWith(DELAYED) ? 'En viaje' : state.slice(0, 120);
}

/** The search's row for the requested guide. */
export function readAndesmarGuide(body: string, guide: AndesmarGuide): AndesmarGuideRow {
  const rows = andesmarTable(body, 'guide search');
  if (!rows.length) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} found no guide under the number`, { reason: 'portal_not_found' });
  }
  const mine = rows.filter((row) => {
    const written = isRecord(row) ? writtenGuide(row.NroGuia) : null;
    return written !== null && sameGuide(written, guide);
  });
  if (!mine.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another guide`);
  if (mine.length > 1) invalid(`${PROVIDER} returned the guide twice`);
  const row = mine[0] as Record<string, unknown>;
  if (typeof row.GuiaID !== 'number' || !Number.isSafeInteger(row.GuiaID)) invalid(`${PROVIDER} returned a guide without its id`);
  return {
    guide: writtenGuide(row.NroGuia)!, id: row.GuiaID,
    state: currentState(row.EstadoActual),
    service: clean(row.UnidadVentaDescrip, 80),
    recipient: clean(row.Destinatario, 120),
    destination: clean(row.Destino, 160),
    issued: wallClock(row.FechaEmision),
  };
}

/** The guide's history, newest first. */
export function readAndesmarHistory(body: string, id: number): CarrierEvent[] {
  const rows = andesmarTable(body, 'history');
  const events = rows.map((row, index) => {
    if (!isRecord(row)) invalid(`${PROVIDER} returned an invalid history row`);
    if (row.GuiaID !== id) throw new IndeterminateError(PROVIDER, `${PROVIDER} returned another guide's history`);
    const local = wallClock(row.FechaHis);
    if (!local) invalid(`${PROVIDER} returned a history row with an unreadable time`);
    const description = clean(row.DescripcionEstadoHistorico, 200) || clean((typeof row.Estado === 'string' ? row.Estado : '').replace(/<[^>]*>/g, ''), 200);
    if (!description) invalid(`${PROVIDER} returned a history row without its state`);
    const code = typeof row.CodigoEstadoHistorico === 'number' ? String(row.CodigoEstadoHistorico) : clean(row.CodigoEstadoHistorico, 12);
    const location = [clean(row.LocalidadDescrip, 80), clean(row.Provincia, 80)].filter(Boolean).join(', ');
    const staged = andesmarStage(code, description);
    const event: CarrierEvent = {
      local_time: local, description,
      ...(location ? { location } : {}),
      ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    return { event, index };
  });
  return events.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index).map(({ event }) => event);
}

/** The guide's current state and history. A guide whose history the services no longer keep is its summary. */
export function parseAndesmar(guide: AndesmarGuideRow, events: CarrierEvent[]): CarrierResult {
  const newest = events[0];
  // The current state the search names, else the newest row's.
  const named = guide.state ? andesmarStage('', guide.state) : null;
  const staged: ClassifiedWording | null = named
    ?? (newest?.stage ? { stage: newest.stage, source: newest.stage_source ?? 'carrier_map' } as ClassifiedWording : null);
  const updated = newest?.local_time ?? guide.issued;
  return {
    status: staged ? languageStageStatus(staged.stage) : 'unknown',
    ...(staged ? { current_stage: staged.stage, current_stage_source: staged.source } : {}),
    last_status_text: guide.state || newest?.description || null,
    last_update: null,
    ...(updated ? { last_update_local: updated } : {}),
    expected_delivery: null,
    ...(guide.recipient ? { receiver_name: guide.recipient } : {}),
    ...(guide.destination ? { receiver_address: guide.destination } : {}),
    ...(guide.service ? { service_name: guide.service } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
