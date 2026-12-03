/**
 * La Nuova Posta's tracker. The tracking page at `nuovaposta.com/tracking/<number>/` posts the number as
 * `trackingcode` to `posta.glnp.it/index.php/api/getTrackingInfo`, which answers a JSON list. A known item is
 * `['OK', title, { tracking: rows }, status, office]`: each row is the scan's time ("2026-03-02 09:14:00"), its
 * text and place, then the id of the office that took the item in, and, when another courier delivers it, that
 * courier's name, its number and a link to its site. `status` is the item's state and `office` the id of the
 * office holding it for collection. A refusal is `[code, 'Tracking errato']`: E1 for a number that is not
 * thirteen digits, E3 for a product its first digits do not name, E4 for a zero office part and E9 for a number
 * of a valid shape that the tracker does not hold.
 *
 * The page shows a scan's time as it comes, without a zone: a wall clock in Italy.
 */
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { OFFICES } from './offices.js';

export const PROVIDER = 'La Nuova Posta';
export const LNP_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// Thirteen digits: a product whose first digit is 1, 2, 3, 4, 6 or 7 and whose second is 0, then an office part
// that is not 000. The tracker refuses any other shape before it looks the number up.
const NUMBER = /^[1-467]0\d(?!000)\d{10}$/;
// "2026-03-02 09:14:00", seconds optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
// The tracker's codes for a shape it cannot have issued.
const MALFORMED = new Set(['E1', 'E3', 'E4']);
const PARTNER_NUMBER = /^[A-Z0-9]{6,40}$/;

/** La Nuova Posta's scans are free text in Italian, without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');

/** A La Nuova Posta number, without spaces, as the tracking page sends it, in the shape the tracker accepts. */
export function normalizeLnpNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are thirteen digits of a product and office it issues`);
  return number;
}

/** A scan's wall clock, checked as a real date and time. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  const day = match && calendarDay(Number(match[1]), Number(match[2]), Number(match[3]));
  if (!match || !day) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  return `${day}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** The courier that delivers the item and its number, when the catalog knows the courier and its rules take the number. */
function handoff(name: string, code: string, link: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const number = normalizeTrackingNumber(code);
  if (!name || !PARTNER_NUMBER.test(number)) return {};
  const carrier = carrierIdFromPartner(name, link);
  if (!carrier || carrier === 'la-nuova-posta' || !(detectCarrierMatch(number).candidates as string[]).includes(carrier)) return {};
  return { delivery_carrier: carrier, delivery_tracking_number: number };
}

/** The office holding the item for collection, by the name and address the tracking page gives its id. */
function pickupPoint(value: unknown): string | undefined {
  const office = OFFICES[text(value, 12)];
  return office ? `${office[0]}\n${office[1]}` : undefined;
}

/**
 * The reply for one number: its scans newest first, staged by the item's status when its wording names a stage
 * other than transit, else by the scans; the office holding it; and the courier that delivers it.
 */
export function parseLnpReply(body: string, raw: string): CarrierResult {
  normalizeLnpNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  const fields: readonly unknown[] = Array.isArray(reply) ? reply : [];
  const code = fields[0];
  if (typeof code !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (code === 'E9') throw new NotFoundError(PROVIDER);
  if (MALFORMED.has(code)) throw new InvalidInputError(PROVIDER, `${PROVIDER} refused the number's shape (${code})`);
  if (code !== 'OK') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  const detail = fields[2];
  if (!isRecord(detail)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid tracking record`);
  // The page walks the rows with $.each, which takes a list or an object.
  const rows = Array.isArray(detail.tracking) ? detail.tracking : isRecord(detail.tracking) ? Object.values(detail.tracking) : null;
  if (!rows || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
  if (fields[3] != null && typeof fields[3] !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);

  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  // As the page does, the last row naming a courier names the one that delivers the item.
  let courier: Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> = {};
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 3) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const local_time = wallClock(row[0]);
    if (row.length >= 5) courier = handoff(text(row[4], 80), text(row[5], 64), text(row[6], 500));
    const description = text(row[1], 300);
    if (!description) continue;
    const location = text(row[2], 120);
    const key = JSON.stringify([local_time, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  const pickup = pickupPoint(fields[4]);
  if (!events.length) {
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed',
      deliveryCarrier: courier.delivery_carrier, deliveryTrackingNumber: courier.delivery_tracking_number });
  }

  // Newest first; the reply's own order breaks ties.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const status = classifyWording(text(fields[3], 300), 'in_transit');
  const lead = leadingScan(events, statusMap);
  // The item's status leads when it names a stage; a status that only says the item travels leaves it to the scans.
  const byStatus = status.source !== 'none' && (status.stage !== 'in_transit' || !lead);
  const stage = byStatus ? status.stage : lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: byStatus ? status.source : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(pickup ? { pickup_point: pickup } : {}),
    ...courier,
    events,
  };
}
