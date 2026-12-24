/**
 * Fast Track's tracker. The tracking page at fasttrack.com.ar asks one of two JSON services on its own
 * site, `wp-json/package-tracker/v1/nacional` or `.../internacional`, with the code as `code`. A code the
 * service holds gets `status` "ok", the shipment's state (`guia.estado`), its dated scans (`guia.fechas`:
 * `estado`, `descripcion`, `fecha`, `hora`, and `receptor`, who received it) and an agreed delivery date
 * (`fecha_pactada`). A code the national service does not hold gets `status` "error" and the message
 * "Tracker no encontrado.".
 *
 * The page shows a scan's date and hour as they come, so a scan without an offset is a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Fast Track';
// A code's reply is a few kilobytes.
export const FASTTRACK_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// The services take 8 to 20 letters and digits, and refuse any other code before looking it up.
const NUMBER = /^[A-Z0-9]{8,20}$/;
// A day as "05/03/2026" or "2026-03-05", maybe with its time.
const DAY = /^(?:(\d{1,2})[/-](\d{1,2})[/-](\d{4})|(\d{4})-(\d{2})-(\d{2}))(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const HOUR = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*hs?\.?)?$/i;
// The national service's message for a code it does not hold.
const NOT_FOUND = /no\s+encontrad/i;

/** Fast Track's states are free text in Spanish: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');
const pad = (value: string | number) => String(value).padStart(2, '0');

/** A Fast Track code, upper case and without spaces, as the services take it. */
export function normalizeFastTrackNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} codes are 8 to 20 letters and digits`);
  return number;
}

/** A day, as YYYY-MM-DD, checked as a real date, with the time it may carry. */
function readDay(value: unknown): { day: string; time?: [number, number, number] } | null {
  const match = DAY.exec(text(value, 40));
  if (!match) return null;
  const [day, month, year] = match[1] ? [Number(match[1]), Number(match[2]), Number(match[3])] : [Number(match[6]), Number(match[5]), Number(match[4])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return { day: `${year}-${pad(month)}-${pad(day)}`, ...(match[7] ? { time: [Number(match[7]), Number(match[8]), Number(match[9] ?? 0)] } : {}) };
}

/** A scan's wall clock from its date and hour, or its day alone when it has no hour. */
function readClock(date: unknown, hour: unknown): string | null {
  const day = readDay(date);
  if (!day) return null;
  const written = text(hour, 20);
  const match = written ? HOUR.exec(written) : null;
  if (written && !match) return null;
  const time = match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : day.time;
  if (!time) return day.day;
  if (time[0]! > 23 || time[1]! > 59 || time[2]! > 59) return null;
  return `${day.day}T${pad(time[0]!)}:${pad(time[1]!)}:${pad(time[2]!)}`;
}

const staged = (wording: string): ClassifiedWording | null => {
  if (!wording) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
};

/** One service's reply: the scans newest first, staged by their wording, and the agreed delivery date. */
export function parseFastTrackReply(body: string, raw: string): CarrierResult {
  normalizeFastTrackNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.status !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.status !== 'ok') {
    if (reply.status === 'error' && NOT_FOUND.test(text(reply.mensaje, 200))) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  const shipment = reply.guia;
  if (!isRecord(shipment)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  const scans = shipment.fechas ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const read: CarrierEvent[] = [];
  const receivers = new Map<CarrierEvent, string>();
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const state = text(scan.estado, 160);
    const detail = text(scan.descripcion, 300);
    if (!state && !detail) continue;
    const local_time = readClock(scan.fecha, scan.hora);
    if (!local_time) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    // The state, then its detail when it adds one.
    const description = state && detail && detail.toLowerCase() !== state.toLowerCase() ? `${state}: ${detail}` : state || detail;
    const key = JSON.stringify([local_time, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const stage = staged(state) ?? staged(detail);
    const event: CarrierEvent = { local_time, description, ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) };
    read.push(event);
    receivers.set(event, text(scan.receptor, 120));
  }
  if (!read.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; scans at the same time keep the reply's order, read from its newest end.
  const events = read.length > 1 && read[0]!.local_time! < read.at(-1)!.local_time! ? read.reverse() : read;
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  // The shipment's state names its stage when the shared rules read it; else the scans do.
  const state = staged(text(shipment.estado, 160));
  const lead = state ? undefined : leadingScan(events, statusMap);
  const stage = (state?.stage ?? lead?.stage) as Stage | undefined;
  const agreed = readDay(reply.fecha_pactada);
  // Who received the parcel, as its delivery names them.
  const signatory = stage === 'delivered' ? events.map((event) => (event.stage === 'delivered' ? receivers.get(event) : '')).find(Boolean) : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: state?.source ?? lead?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: agreed?.day ?? null,
    ...(signatory ? { signed_by: signatory } : {}),
    events,
  };
}
