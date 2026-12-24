/**
 * Dylo Express's tracker. The single-page app at dashboard-parner.dylo.com/rastreo asks
 * `/analytics-api/tracking/<guide>` on its own host, which answers `valid` and, for a guide it holds, `data`:
 * the guide (`guide`: `numero_guia`, the carrier and service, the status `estatus`, the creation date `fecha`
 * and the delivery date `eta_real`), its tags, the origin and destination (`name`, `city`, `state`) and the
 * scans (`events`: `date`, `time`, `description`). A guide it holds nothing for gets HTTP 404, `valid` false,
 * no `data` and the message "No se encontró información para esta guía".
 *
 * The app shows a scan's date and time as they come, so they are a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Dylo Express';
export const DYLO_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The tracker's example is DYL- and eight digits; partners' guides may differ: 6 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// A scan's date, "2026-03-02" or day first as Mexico writes it, "02/03/2026".
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_DATE = /^(\d{2})[/-](\d{2})[/-](\d{4})$/;
// A scan's time, "09:14", "09:14:22" or "9:14 p. m.".
const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:\s*([ap])\.?\s*m\.?)?$/i;
// The tracker's message for a guide it does not hold.
const NOT_FOUND = /no\s+se\s+encontr[oó]\s+informaci[oó]n/i;

/**
 * The guide's `estatus`, as the app's progress rail reads it. A status it does not list is "en proceso",
 * which says nothing, and leaves the stage to the scans.
 */
const PARCEL_STAGES: ReadonlyMap<string, Stage> = new Map([
  ['CREADA', 'registered'], ['PREGUIA', 'registered'], ['ENVIADO', 'registered'], ['PROGRAMADO', 'registered'],
  ['RECOLECTADO', 'accepted'],
  ['EN TRANSITO', 'in_transit'], ['EN TRÁNSITO', 'in_transit'], ['EN_TRANSITO', 'in_transit'],
  ['PLAZA ORIGEN', 'in_transit'], ['PLAZA DESTINO', 'in_transit'], ['OFICINA', 'in_transit'],
  ['EN REPARTO', 'out_for_delivery'],
  ['ENTREGADO', 'delivered'],
  ['CANCELADA', 'exception'], ['CANCELADO', 'exception'], ['INCIDENCIA', 'exception'],
  ['DEVOLUCION', 'returned'],
]);

/** Dylo's scans are free text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');
// A guide as the tracker may write it: case, spaces and hyphens aside.
const bare = (value: string) => value.toUpperCase().replace(/[\s-]+/gu, '');

/**
 * A Dylo guide, upper case and without spaces, as the app sends it. A Dylo guide gets back the hyphen the
 * tracker's example writes after DYL, which the shared normalization drops.
 */
export function normalizeDyloNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} guides are 6 to 40 letters, digits and hyphens`);
  return number.replace(/^DYL-?(\d+)$/u, 'DYL-$1');
}

/** A scan's wall clock from its date and time, checked as a real date and time. */
function readClock(dateValue: unknown, timeValue: unknown): string | null {
  const written = text(dateValue, 20);
  const iso = ISO_DATE.exec(written);
  const dayFirst = iso ? null : DAY_DATE.exec(written);
  const ymd = iso ? [iso[1]!, iso[2]!, iso[3]!] : dayFirst ? [dayFirst[3]!, dayFirst[2]!, dayFirst[1]!] : null;
  const clock = TIME.exec(text(timeValue, 20));
  if (!ymd || !clock) return null;
  let hour = Number(clock[1]);
  const meridiem = clock[4]?.toLowerCase();
  if (meridiem && (hour < 1 || hour > 12)) return null;
  if (meridiem === 'p' && hour < 12) hour += 12;
  if (meridiem === 'a' && hour === 12) hour = 0;
  const [year, month, day] = ymd.map(Number) as [number, number, number];
  const [minute, second] = [Number(clock[2]), Number(clock[3] ?? 0)];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour
    || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second) return null;
  return `${ymd[0]}-${ymd[1]}-${ymd[2]}T${String(hour).padStart(2, '0')}:${clock[2]}:${clock[3] ?? '00'}`;
}

const isNotFound = (reply: Record<string, unknown>) => reply.valid === false && reply.data == null && NOT_FOUND.test(text(reply.message, 200));

/** Whether a reply is the tracker's own answer that it holds nothing for the guide, which it sends with HTTP 404. */
export function isDyloNotFound(body: string): boolean {
  try {
    const reply: unknown = JSON.parse(body);
    return isRecord(reply) && isNotFound(reply);
  } catch {
    return false;
  }
}

/**
 * The tracker's reply for one guide: its scans newest first, staged by their wording, and the guide's status.
 * The service and the destination's town and state are read. The origin, the destination's name, the tags and
 * the carrier stay out.
 */
export function parseDyloReply(body: string, raw: string): CarrierResult {
  const number = normalizeDyloNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.valid !== true) {
    if (isNotFound(reply)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  const data = reply.data;
  const guide = isRecord(data) ? data.guide : undefined;
  if (!isRecord(data) || !isRecord(guide)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid guide`);
  if (bare(text(guide.numero_guia, 64)) !== bare(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another guide`);
  const scans = data.events ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans as unknown[]) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(scan.description, 300);
    if (!description) continue;
    const local = readClock(scan.date, scan.time);
    if (!local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order breaks ties.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const parcel = PARCEL_STAGES.get(text(guide.estatus, 40).toUpperCase().replace(/\s+/gu, ' '));
  const lead = leadingScan(events, statusMap);
  const stage = parcel ?? (lead?.stage as Stage | undefined);
  // The app shows the service beside the guide, and where it goes as a town and its state.
  const service = text(guide.servicio, 80);
  const destination = isRecord(data.destination) ? [text(data.destination.city, 80), text(data.destination.state, 80)].filter(Boolean).join(', ') : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: parcel ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(destination ? { receiver_address: destination } : {}),
    ...(service ? { service_name: service } : {}),
    events,
  };
}
