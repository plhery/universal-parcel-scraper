/**
 * Oxperta Express's tracker. Its tracking widget asks `GET tracking-pro.oxperta.com/api/tracking/<localizador>`.
 * A known shipment is HTTP 200 and its record: the number (`localizador`), its state (`estado`), the
 * delivery town (`poblacionEntrega`), the carrier that delivers it (`courier`) and its scans oldest first
 * (`tracking`: a code `codigo`, a clock `fecha`, a wording `descripcion` and a kind `tipo`). An unknown
 * shipment is HTTP 404 with `{"error":"Envío no encontrado"}`.
 *
 * A scan's clock has no zone, and the widget prints it as it is, so it is a wall clock; a date alone
 * stays a day.
 */
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { oxpertaCodeStage, oxpertaStage, oxpertaStateLabel, statusMap } from './status.js';

export const PROVIDER = 'Oxperta Express';
// A record is a few kilobytes.
export const OXPERTA_MAX_BYTES = 256 * 1024;
const MAX_SCANS = 200;
// The widget's check: 8 to 30 letters and digits.
const NUMBER = /^[A-Z0-9]{8,30}$/;
/** The tracker's error for a shipment it does not hold. */
export const NOT_FOUND_ERROR = 'Envío no encontrado';
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access Denied)|_cf_chl_opt|cf-turnstile|captcha/i;
// "2026-03-14T12:05", "2026-03-14 12:05:30" or "2026-03-14"; a zone, when one comes, makes it an instant.
const FECHA = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');

/** An Oxperta Express localizador, upper case and without spaces. */
export function normalizeOxpertaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} tracking numbers are 8 to 30 letters and digits`);
  return number;
}

/** Whether an HTTP 404 answer is the tracker's not-found error, and nothing else. */
export function isOxpertaNotFound(body: string): boolean {
  try {
    const reply: unknown = JSON.parse(body);
    return isRecord(reply) && Object.keys(reply).length === 1 && reply.error === NOT_FOUND_ERROR;
  } catch {
    return false;
  }
}

/** A scan's clock: a wall clock or a day, or an instant when it states a zone; null when it cannot be read. */
function readFecha(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = FECHA.exec(text(value, 40));
  if (!match) return null;
  const [, year, month, day, hour, minute, second = '00', zone] = match;
  const check = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (check.getUTCMonth() !== Number(month) - 1 || check.getUTCDate() !== Number(day)) return null;
  if (hour === undefined) return { local_time: `${year}-${month}-${day}` };
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  const wall = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  if (!zone) return { local_time: wall };
  const offset = zone === 'Z' ? 'Z' : zone.replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

const isIncident = (scan: Record<string, unknown>) => text(scan.tipo, 20).toUpperCase() === 'INCIDENCIA'
  || text(scan.codigo, 60).toUpperCase() === 'INCIDENCIA';

/**
 * The carrier that delivers the shipment, when the record names a catalog carrier other than Oxperta
 * Express and the localizador is one of that carrier's numbers: the record gives no other number.
 */
function partner(courier: unknown, number: string): Pick<CarrierResult, 'delivery_carrier'> {
  const name = text(courier, 64);
  const carrier = name ? carrierIdFromName(name) : undefined;
  if (!carrier || carrier === 'oxperta-express') return {};
  return (detectCarrierMatch(number).candidates as string[]).includes(carrier) ? { delivery_carrier: carrier } : {};
}

/** The record for one localizador: its state and its scans newest first. */
export function parseOxpertaReply(body: string, raw: string): CarrierResult {
  const number = normalizeOxpertaNumber(raw);
  if (BLOCKED.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.error !== undefined) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered with an error`);
  // The widget shows the number asked when the record leaves it out; one it states must be that number.
  const echoed = text(reply.localizador, 64).toUpperCase().replace(/\s+/gu, '');
  if (echoed && echoed !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);
  const scans: unknown = reply.tracking ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_SCANS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const handoff = partner(reply.courier, number);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  // Oldest first in the reply, and the widget lists them in reverse.
  for (const scan of [...(scans as unknown[])].reverse()) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const code = text(scan.codigo, 60).toUpperCase();
    const description = text(scan.descripcion, 300) || (code ? oxpertaStateLabel(code) : '');
    if (!description) continue;
    const when = readFecha(scan.fecha);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const key = JSON.stringify([when, code, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    // The widget marks an incident by its kind or its code, whatever its wording.
    const staged = isIncident(scan) ? { stage: 'exception' as const, source: 'carrier_map' } : oxpertaStage(code, description);
    events.push({ ...when, description, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed', ...(handoff.delivery_carrier ? { deliveryCarrier: handoff.delivery_carrier } : {}) });

  // As the widget heads the page: an incident, as the state or the newest scan, else the state, else the newest scan.
  const state = text(reply.estado, 60).toUpperCase();
  const newestScan = scans[scans.length - 1] as unknown;
  const incident = state === 'INCIDENCIA' || (isRecord(newestScan) && isIncident(newestScan));
  const stated = incident ? 'exception' : oxpertaCodeStage(state);
  const lead = stated ? undefined : leadingScan(events, statusMap);
  const stage = (stated ?? lead?.stage) as Stage | undefined;
  const latest = events[0]!;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: stated ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: incident ? oxpertaStateLabel('INCIDENCIA') : state ? oxpertaStateLabel(state) : latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(text(reply.poblacionEntrega, 80) ? { receiver_address: text(reply.poblacionEntrega, 80) } : {}),
    ...handoff,
    events,
  };
}
