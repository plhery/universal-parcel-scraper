/**
 * Tracopa's parcel tracker. The page at tracopacr.com/Servicios_encomiendas posts the guía as JSON
 * (`E_ENC_BUSQUEDA_CONSULTA`) to `Servicios_encomiendas/Consultar_Guia`, after a reCAPTCHA checkbox that only
 * enables its button: the route does not check it. The reply is a list of the guía's scans: the guía
 * (`E_ENC_NUMERO_GUIA`, a number), the time (`E_ENC_FECHA`, "14/03/2026 10:32:05 AM", or "0" for a step not yet
 * reached), the agency (`E_ENC_DESCRIPCION_AGENCIA`) and the wording (`E_ENC_DETALLE_TRANSACCION`), whether it is
 * the latest (`E_ENC_ULTIMO_MOVIMIENTO`), the origin and destination agencies, and where the guía stands on the
 * page's rail (`E_ENC_ORIGEN_CAMINO_DESTINO`: 1 at the origin, 2 on the way, 3 at the destination). An unknown
 * guía gets an empty list. Each row also carries the server's `KEY` and `SECRET`, which are never read.
 *
 * The page shows a scan's time as it comes, without an offset: a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Tracopa';
export const TRACOPA_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// The page takes digits only; Tracopa publishes no length.
const NUMBER = /^\d{1,12}$/;
// "14/03/2026 10:32:05 AM": day, month, year and a twelve-hour time.
const CLOCK = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP])\.?\s*M\.?$/iu;
// The rail's stand before the scans' wording says more: at the origin agency, or on the way.
const RAIL: ReadonlyMap<number, Stage> = new Map([[1, 'accepted'], [2, 'in_transit']]);

/** Tracopa's scans are Spanish wording without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const guide = (value: string) => value.replace(/^0+(?=\d)/u, '');

/** A Tracopa guía, digits only, as the tracking page sends it. */
export function normalizeTracopaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} guías are up to 12 digits`);
  return number;
}

/** A scan's wall clock in 24 hours, checked as a real date and time, or null for a step not yet reached. */
function wallClock(value: unknown): string | null | undefined {
  const written = typeof value === 'number' ? String(value) : text(value, 40);
  if (written === '0' || written === '') return null;
  const match = CLOCK.exec(written);
  if (!match) return undefined;
  const day = calendarDay(Number(match[3]), Number(match[2]), Number(match[1]));
  const hour12 = Number(match[4]);
  if (!day || hour12 < 1 || hour12 > 12 || Number(match[5]) > 59 || Number(match[6] ?? 0) > 59) return undefined;
  const hour = (hour12 % 12) + (match[7]!.toUpperCase() === 'P' ? 12 : 0);
  return `${day}T${String(hour).padStart(2, '0')}:${match[5]}:${match[6] ?? '00'}`;
}

/** The guía's scans newest first, staged by their wording, and the rail's stand when the wording says nothing. */
export function parseTracopaReply(body: string, raw: string): CarrierResult {
  const number = normalizeTracopaNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.trim());
  } catch (cause) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
  // The page reads an empty answer as "No se encontraron datos para el número de guía ingresado."
  if (reply === null) throw new NotFoundError(PROVIDER);
  if (!Array.isArray(reply) || reply.length > MAX_EVENTS || !reply.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
  }
  if (!reply.length) throw new NotFoundError(PROVIDER);
  const echoed = (row: Record<string, unknown>) => (typeof row.E_ENC_NUMERO_GUIA === 'number' || typeof row.E_ENC_NUMERO_GUIA === 'string'
    ? guide(String(row.E_ENC_NUMERO_GUIA).trim()) : '');
  if (reply.some((row) => echoed(row) !== guide(number))) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another guía`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  let rail: number | undefined;
  for (const row of reply) {
    if (row.E_ENC_ULTIMO_MOVIMIENTO === 1 && typeof row.E_ENC_ORIGEN_CAMINO_DESTINO === 'number') rail = row.E_ENC_ORIGEN_CAMINO_DESTINO;
    const description = text(row.E_ENC_DETALLE_TRANSACCION, 300);
    const local = wallClock(row.E_ENC_FECHA);
    if (local === undefined) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    if (!description || local === null) continue;
    const location = text(row.E_ENC_DESCRIPCION_AGENCIA, 160);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order breaks ties.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const railed = rail === undefined ? undefined : RAIL.get(rail);
  const stage = (lead?.stage as Stage | undefined) ?? railed;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead?.stage ? lead.stage_source ?? 'carrier_map' : 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
