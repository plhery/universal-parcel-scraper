/**
 * Búho Logistics' tracker at tracking.buhologistics.com. The page posts the number as `tracking_id` to
 * `api.tracking.buhologistics.com/tracking/orderstatus`, which answers `{code: "success", data}` for an order and HTTP
 * 401 with `{status: {code: "error", message: "Order not found"}}` for a number it does not hold. The page draws the
 * order's status code (`status`) on a five-step rail, its wording (`status_text`), the delivery carrier (`carrier`) and
 * that carrier's tracking link. The reply also dates the status (`last_update`) and lists the delivery incidents
 * (`incident_history`: `date`, `type`, `category`, `description`) and names who took the parcel (`signed`). The
 * recipient (`customer`) is not read.
 */
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Búho Logistics';
export const BUHO_MAX_BYTES = 256 * 1024;
const MAX_ROWS = 200;
// The page sends 4 to 40 characters; taken here as letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
// "2024-06-12 20:19:00", seconds optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
// The message of the lookup's answer for a number it does not hold.
const NOT_FOUND = /^order not found$/i;
// The clause of a delivery's wording that names who took the parcel, as `signed` does.
const RECEIVER = /,?\s*recibi[óo](?![\p{L}\p{N}]).*$/isu;
// A branch's or a reference's code in place of a name, such as "DEV PBC01WE635599".
const CODED = /\d{2}/u;

// The status codes the page places on its rail, and the rail's Spanish labels. The page draws an incident and a return
// on the step of the collection; their codes say more.
const CODES: ReadonlyMap<string, { stage: Stage; label: string }> = new Map([
  ['order_created', { stage: 'registered', label: 'Orden recibida' }],
  ['order_completed', { stage: 'registered', label: 'Orden surtida' }],
  ['assigned', { stage: 'accepted', label: 'Recolectado en centro de distribución' }],
  ['incident', { stage: 'exception', label: 'Recolectado en centro de distribución' }],
  ['return', { stage: 'returned', label: 'Recolectado en centro de distribución' }],
  ['started', { stage: 'in_transit', label: '¡En ruta!' }],
  ['successful', { stage: 'delivered', label: 'Entregado' }],
]);
const STATUS_MAP: CarrierStatusMap = { stage: (code) => (code ? CODES.get(code)?.stage : undefined), gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const first = (max: number, ...values: unknown[]) => values.map((value) => text(value, max)).find(Boolean) ?? '';
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A Búho number, upper case and without spaces. */
export function normalizeBuhoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

/** A wall clock of the reply. It states no zone. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  }
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** The status wording without the clause naming who took the parcel. */
function statusWording(data: Record<string, unknown>): string {
  let wording = text(data.status_text, 300).replace(RECEIVER, '').trim();
  const signed = text(data.signed, 200);
  if (signed.length >= 3) wording = wording.split(signed).join('').replace(/[\s,/]+$/u, '').trim();
  return wording;
}

/** The delivery carrier and its number, when the reply names a carrier the catalog tracks and the number fits it. */
function handoff(data: Record<string, unknown>, number: string): { delivery_carrier: string; delivery_tracking_number: string } | null {
  const name = text(data.carrier, 64);
  const partner = name ? carrierIdFromName(name) : undefined;
  if (!partner || partner === 'buho-logistics' || !/^[A-Z0-9]{4,40}$/.test(number)) return null;
  return (detectCarrierMatch(number).candidates as string[]).includes(partner) ? { delivery_carrier: partner, delivery_tracking_number: number } : null;
}

/** The lookup's answer for one number, as `status` HTTP status: the status and the incidents, newest first. */
export function parseBuhoReply(body: string, raw: string, status = 200): CarrierResult {
  const number = normalizeBuhoNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (isRecord(reply.status) && reply.status.code === 'error') {
    if (NOT_FOUND.test(text(reply.status.message, 200))) throw new NotFoundError(PROVIDER, `${PROVIDER} has no order under this number`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  if (status !== 200 || reply.code !== 'success') throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  const data = reply.data;
  if (!isRecord(data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid order`);
  const named = squeeze(text(data.tracking_number, 64));
  if (named && named !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);

  const code = text(data.status, 40).toLowerCase();
  const known = CODES.get(code);
  const wording = statusWording(data) || known?.label || '';
  const updated = data.last_update === null || data.last_update === undefined || data.last_update === '' ? null : wallClock(data.last_update);
  const worded = wording ? classifyWording(wording, 'in_transit') : null;
  const staged = known ? { stage: known.stage, source: 'carrier_map' } : worded && worded.source !== 'none' ? worded : null;

  const kept: { event: CarrierEvent; index: number }[] = [];
  // The status, dated by the order's last update.
  if (updated && wording) {
    kept.push({ index: 0, event: { local_time: updated, description: wording, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) } });
  }
  const incidents = data.incident_history ?? [];
  if (!Array.isArray(incidents) || incidents.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid incidents`);
  const seen = new Set<string>();
  for (const incident of incidents as unknown[]) {
    if (!isRecord(incident)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid incident`);
    const description = first(300, incident.type, incident.description, incident.category);
    if (!description) continue;
    const local = wallClock(incident.date);
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    // An incident the wording rules do not stage is an exception: the reply lists it among the incidents.
    const rule = classifyWording(description, 'exception');
    kept.push({ index: kept.length, event: { local_time: local, description,
      stage: rule.stage, stage_source: rule.source === 'none' ? 'carrier_map' : rule.source } });
  }
  if (!kept.length && !staged) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; the status comes before an incident of the same minute.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const lead = events.length ? leadingScan(events, STATUS_MAP) : undefined;
  const stage = (lead?.stage as Stage | undefined) ?? staged?.stage;
  const source = lead ? lead.stage_source : staged?.source;
  const latest = events[0];
  const signed = stage === 'delivered' ? text(data.signed, 120) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source ?? 'carrier_map' } : {}),
    last_status_text: latest?.description ?? (wording || null),
    ...(latest ? {} : code ? { provider_code: code } : {}),
    last_update: null,
    ...(latest ? { last_update_local: latest.local_time! } : {}),
    expected_delivery: null,
    ...(/\p{L}{2}/u.test(signed) && !CODED.test(signed) ? { signed_by: signed } : {}),
    ...handoff(data, number),
    // The reply holds the status and the incidents, not the carrier's scans.
    summary_only: true,
    events,
  };
}
