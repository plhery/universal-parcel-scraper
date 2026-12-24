/**
 * TinyPack's tracker. The tracking page at tinypack.mx/rastreo asks `api-portal.tinypack.mx/publicos/servicios/rastreo-cp-cyd`
 * for the guía in `TramaDeCPoEmbarque`. It answers two lists: the guía's record and its branch moves. The record has
 * the guía (`NRASTREO`), a status code (`CODIGO_EVENTO`), whether it is delivered home or collected at the branch
 * (`TIPOENVIO`, E.A.D. or OCURRE), the dates of documentation, of reception at the destination branch and of delivery
 * (`CP_FECHA`, `FECHA_REC`, `FECHA_ENT` with `HORA_ENT`), the sender (`NOMBREO`), the recipient (`NOMBRED`), the city it
 * goes to (`CIUDADD`) and who received it (`QUIEN_REC`). Each move has a branch (`CYDSucursal`), a direction (`CYDTipoMov`, 1 for a departure) and a day (`CYDFecha`).
 * A guía it does not hold gets HTTP 404 and an error row: "La Trama ingresada no existe o está cancelada."
 *
 * The page shows the days as they come, without a clock, and lists a branch's departure or arrival once.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'TinyPack';
// A guía's reply is a few kilobytes.
export const TINYPACK_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// The page's shape of a guía: two to five letters, a branch's prefix, and up to fourteen digits.
const GUIA = /^([A-Z]{2,5})(\d{1,14})$/;
// "2026-03-04", or with a time.
const DAY = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const HOUR = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
// The tracker's answer for a guía it does not hold, or one that was cancelled.
const MISSING = /no existe|cancelad/i;

/** The page's label for each status code and its stage, as statuses.json records them. */
const CODES: ReadonlyMap<number, { wording: string; stage: Stage }> = new Map(statuses.entries
  .map((entry) => [Number(entry.code), { wording: entry.wording, stage: entry.stage as Stage }]));

/** TinyPack's moves and dates have no codes; the parser stages them itself. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A person's name or a town the record gives; "N/A" stands for none. */
const named = (value: unknown) => {
  const words = text(value, 120);
  return /\p{L}/u.test(words) && !/^(?:N\/?A|NULL|NINGUNO)$/i.test(words) ? words : '';
};

/** A TinyPack guía, upper case and without spaces. */
export function normalizeTinypackGuia(raw: string): string {
  const guia = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!GUIA.test(guia)) throw new InvalidInputError(PROVIDER, `${PROVIDER} guías are two to five letters and up to fourteen digits`);
  return guia;
}

/**
 * The guía as the tracking page sends it: a prefix of three or four letters ending in L in lower case, with 00 before
 * its digits, and any other guía as it is.
 */
export function tinypackQuery(guia: string): string {
  const [, letters, digits] = GUIA.exec(guia)!;
  return letters!.length > 2 && letters!.length <= 4 && letters!.endsWith('L') ? `${letters!.toLowerCase()}00${digits}` : guia;
}

/** The same guía, its digits without their leading zeros, as the tracker matches them. */
const sameGuia = (value: unknown, guia: string) => {
  const match = GUIA.exec(text(value, 40).toUpperCase());
  const [, letters, digits] = GUIA.exec(guia)!;
  return match !== null && match[1] === letters && BigInt(match[2]!) === BigInt(digits!);
};

/** A day, or a day and time, as a wall clock checked as a real date; an empty or zero date is none. */
function wallClock(value: unknown, hour?: unknown): string | null | undefined {
  const raw = text(value, 40);
  if (!raw || raw.startsWith('0000-00-00')) return undefined;
  const match = DAY.exec(raw);
  if (!match) return null;
  const [year, month, day] = match.slice(1, 4).map(Number) as [number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  const time = match[4] ? match.slice(4, 7) : HOUR.exec(text(hour, 20))?.slice(1, 4);
  if (!time) return date;
  const [hh = '', mm = '', ss = '00'] = time;
  if (Number(hh) > 23 || Number(mm) > 59 || Number(ss) > 59) return null;
  return `${date}T${hh}:${mm}:${ss}`;
}

/** The first error row the reply carries, as the page looks for one anywhere in it. */
function errorOf(value: unknown, depth = 0): string | undefined {
  if (depth > 4) return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = errorOf(item, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  if ((value.ERROR === true || value.ERROR === 1 || value.ERROR === '1') && text(value.MsgError, 300)) return text(value.MsgError, 300);
  return undefined;
}

/**
 * The reply for one guía, HTTP 200 or 404: its documentation, its branch moves and its delivery newest first,
 * and its stage by the status code.
 */
export function parseTinypackReply(body: string, raw: string, httpStatus = 200): CarrierResult {
  const guia = normalizeTinypackGuia(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    if (httpStatus === 404) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: 404 });
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  const error = errorOf(reply);
  if (error !== undefined) {
    if (MISSING.test(error)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  // A 404 without the tracker's error row is a missing route, not a missing guía.
  if (httpStatus === 404) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: 404 });
  if (!Array.isArray(reply) || !Array.isArray(reply[0]) || !isRecord(reply[0][0])) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  const record = reply[0][0];
  if (!sameGuia(record.NRASTREO, guia)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another guía`);
  const moves: unknown = (reply as unknown[])[1] ?? [];
  if (!Array.isArray(moves) || moves.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of moves`);
  const code = typeof record.CODIGO_EVENTO === 'number' ? record.CODIGO_EVENTO : Number(text(record.CODIGO_EVENTO, 4) || NaN);
  const status = CODES.get(code);

  const listed: { event: CarrierEvent; order: number }[] = [];
  const documented = wallClock(record.CP_FECHA);
  if (documented === null) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid documentation date`);
  if (documented) {
    listed.push({ event: { local_time: documented, description: 'Guía documentada', stage: 'registered', stage_source: 'carrier_map' }, order: -1 });
  }
  const received = wallClock(record.FECHA_REC);
  const seen = new Set<string>();
  moves.forEach((move, index) => {
    if (!isRecord(move)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid move`);
    const branch = text(move.CYDSucursal, 120);
    const day = wallClock(move.CYDFecha);
    if (!branch || !day) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid move`);
    const departed = move.CYDTipoMov === 1 || move.CYDTipoMov === '1';
    // The page lists a branch's departure or arrival once, and none dated after the destination branch received the guía.
    const key = `${branch}|${departed}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (received && day.slice(0, 10) > received.slice(0, 10)) return;
    listed.push({ event: { local_time: day, description: `${departed ? 'Salió de' : 'Llegó a'} ${branch}`, location: branch,
      stage: 'in_transit', stage_source: 'carrier_map' }, order: index });
  });
  if (code === 4) {
    const delivered = wallClock(record.FECHA_ENT, record.HORA_ENT);
    if (delivered === null) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid delivery date`);
    if (delivered) {
      listed.push({ event: { local_time: delivered, description: status!.wording, stage: 'delivered', stage_source: 'carrier_map' },
        order: Number.MAX_SAFE_INTEGER });
    }
  }
  if (!listed.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; a day without a clock lists below that day's timed scans, and the reply's order breaks ties.
  listed.sort((a, b) => (a.event.local_time! < b.event.local_time! ? 1 : a.event.local_time! > b.event.local_time! ? -1 : b.order - a.order));
  const events = listed.map(({ event }) => event);
  const latest = events[0]!;
  // At the destination branch, a guía to collect there waits for its recipient.
  const own = status && (code === 1 && text(record.TIPOENVIO, 20).toUpperCase() === 'OCURRE' ? 'ready_for_pickup' : status.stage);
  const lead = leadingScan(events, statusMap);
  const stage = own || (lead?.stage as Stage | undefined);
  const recipient = named(record.NOMBRED);
  const town = named(record.CIUDADD);
  const sender = named(record.NOMBREO);
  const signer = stage === 'delivered' ? named(record.QUIEN_REC) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: own ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: status?.wording ?? latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(recipient ? { receiver_name: recipient } : {}),
    ...(town ? { receiver_address: town } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(sender ? { sender_name: sender } : {}),
    events,
  };
}
