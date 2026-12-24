/**
 * Domesa's tracker. The tracking form at portal.domesa.com.ve posts the guías, separated by commas or dots, as
 * `comprobante` to `wp-json/domesa-resources/get-tracking`, with a reCAPTCHA token that the route does not check.
 * The reply is a list with a row per guía: its number (`numeroguia`), the dates of its last status, delivery and
 * promised delivery, its sender, recipient, cities, piece count and weight, its status (`estatus`) and its scans
 * (`gestiones`: `gestion`, `fecha`, `oficinagestora`, `direccion`). A guía it does not hold gets a row whose
 * `numeroguia` reads "Guia <number> no encontrada" and whose other fields are empty.
 *
 * The page shows a scan's time as it comes, "2026-03-14 10:32:05", without an offset: a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Domesa';
export const DOMESA_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// Domesa publishes no layout; its guías are digits, nine in the public ones.
const NUMBER = /^\d{6,12}$/;
const UNKNOWN = /^Gu[ií]a\s+(\d+)\s+no\s+encontrada$/iu;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const SETTLED = new Set<Stage>(['delivered', 'returned']);
// What the taker's field says when it names nobody.
const NOBODY = /^(?:\P{L}*|n\/?a|null|cliente|destinatario|titular)$/iu;

/** Domesa's scans and statuses are Spanish wording without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Domesa guía, digits only, as the tracking form sends it. */
export function normalizeDomesaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/[\s.-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} guías are 6 to 12 digits`);
  return number;
}

/** A scan's wall clock, checked as a real date and time. */
function wallClock(value: unknown): string | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const day = calendarDay(Number(match[1]), Number(match[2]), Number(match[3]));
  if (!day || Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6] ?? 0) > 59) return null;
  return `${day}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** The promised delivery day, a calendar day. */
function promisedDay(value: unknown): string | null {
  const match = DAY.exec(text(value, 20));
  return match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
}

/** The weight in kilograms the page shows, when it is a positive number. */
function weightOf(value: unknown): number | null {
  const weight = Number(text(value, 20).replace(',', '.'));
  return Number.isFinite(weight) && weight > 0 && weight < 100_000 ? weight : null;
}

/** Who took a delivered parcel, "Persona que Recibe" on the page. */
function takenBy(row: Record<string, unknown>, stage: Stage | undefined): Pick<CarrierResult, 'signed_by'> {
  const signer = stage === 'delivered' ? text(row.personaentrega, 120) : '';
  return NOBODY.test(signer) ? {} : { signed_by: signer };
}

/**
 * The row for one guía: its scans newest first, staged by their wording, its status and promised delivery day,
 * its weight, its town of destination and who took the parcel. The sender and the recipient, which the page leaves
 * out, the town of origin and the scans' addresses are not kept.
 */
export function parseDomesaReply(body: string, raw: string): CarrierResult {
  const number = normalizeDomesaNumber(raw);
  let reply: unknown;
  try {
    // The route writes a byte order mark and blank lines before its JSON.
    reply = JSON.parse(body.trim());
  } catch (cause) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
  // The page reads an empty answer as "Guia no encontrada".
  if (reply === null) throw new NotFoundError(PROVIDER);
  if (!Array.isArray(reply) || !reply.length || !reply.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of guías`);
  const rows = reply.filter((row) => text(row.numeroguia, 80) === number);
  if (!rows.length) {
    const unknown = reply.map((row) => UNKNOWN.exec(text(row.numeroguia, 80))?.[1]);
    if (unknown.includes(number)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the guía`);
  }
  if (rows.length > 1) throw new IndeterminateError(PROVIDER, `${PROVIDER} listed the guía twice`);
  const row = rows[0]!;
  const scans = row.gestiones ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(scan.gestion, 300);
    if (!description) continue;
    const local = wallClock(scan.fecha);
    if (!local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const location = text(scan.oficinagestora, 160);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }

  const status = text(row.estatus, 200);
  const worded = status ? classifyWording(status, 'in_transit') : null;
  const stated = worded && worded.source !== 'none' ? worded : null;
  const weight = weightOf(row.pesofisico);
  const promised = promisedDay(row.fechapromesa);
  const town = text(row.ciudaddestino, 80);
  if (!events.length) {
    if (!status) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
    return {
      status: stated ? languageStageStatus(stated.stage) : 'unknown',
      ...(stated ? { current_stage: stated.stage, current_stage_source: stated.source } : {}),
      last_status_text: status,
      last_update: null,
      expected_delivery: stated && SETTLED.has(stated.stage) ? null : promised,
      ...(weight !== null ? { weight_kg: weight } : {}),
      ...(town ? { receiver_address: town } : {}),
      ...takenBy(row, stated?.stage),
      summary_only: true,
      events: [],
    };
  }

  // Newest first; the reply's own order breaks ties.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = (stated?.stage ?? lead?.stage) as Stage | undefined;
  const source = stated ? stated.source : lead?.stage_source ?? 'carrier_map';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: status || latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: stage && SETTLED.has(stage) ? null : promised,
    ...(weight !== null ? { weight_kg: weight } : {}),
    ...(town ? { receiver_address: town } : {}),
    ...takenBy(row, stage),
    events,
  };
}
