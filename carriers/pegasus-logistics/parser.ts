/**
 * Pegasus Logistics Group's guest tracker on its partner portal. The page at
 * `partners.pegasuslogistics.com/Tracking/ShipmentTrackingWithoutLogin?ID=<number>` asks
 * `api/ShipmentTrackWithoutLogin/<number>`, which answers the shipment: its waybill (`housebill`), status, shipment
 * and scheduled delivery dates, the delivery's time (`podDateTime`) and signer, the shipper's and consignee's
 * addresses and references, pieces, weights and mode, and its history (`trackingNotes`: an HTML `note` and an
 * `eventDate`). A number it holds nothing for gets HTTP 400 with `errorMessage` "Invalid tracking no.". The route
 * takes a whole number of at most 2,147,483,647 and answers anything else "The value '…' is not valid for orderNo.".
 *
 * The page reads a time without an offset as a wall clock and shows it unchanged, so the adapter keeps it so.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Pegasus Logistics';
export const PEGASUS_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
/** The tracker's word for a number it does not hold. */
export const NOT_FOUND_MESSAGE = 'Invalid tracking no.';
/** The largest number the route takes, a 32-bit integer's. */
const LARGEST = 2_147_483_647;
const KILOGRAMS: Readonly<Record<string, number>> = { LB: 0.45359237, LBS: 0.45359237, KG: 1, KGS: 1 };
// "2026-03-14T10:32:05", with or without seconds, fractions and an offset, or "03/14/2026 10:32:05 AM".
const ISO_CLOCK = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const US_CLOCK = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: (\d{1,2}):(\d{2})(?::(\d{2}))? ?([AP]M))?$/i;

/** The tracker's notes are free text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: number) => String(value).padStart(2, '0');

/** A Pegasus waybill number, digits alone and without leading zeros, as the route reads it. */
export function normalizePegasusNumber(raw: string): string {
  const digits = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s+/gu, '') : '';
  const number = /^\d{1,16}$/.test(digits) ? digits.replace(/^0+(?=\d)/u, '') : '';
  if (!number || number.length > 10 || Number(number) > LARGEST || Number(number) < 1) {
    throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are whole numbers up to ${LARGEST}`);
  }
  return number;
}

/** A time: an instant when it states its offset, else a wall clock, checked as a real date and time; or a date alone. */
function readClock(value: unknown): { clock: Pick<CarrierEvent, 'time' | 'local_time'>; date: string; timed: boolean } | null {
  const written = text(value, 40);
  let parts: [number, number, number, number, number, number];
  let offset: string | undefined;
  let timed: boolean;
  const iso = ISO_CLOCK.exec(written);
  if (iso) {
    parts = [Number(iso[1]), Number(iso[2]), Number(iso[3]), Number(iso[4] ?? 0), Number(iso[5] ?? 0), Number(iso[6] ?? 0)];
    offset = iso[7];
    timed = iso[4] !== undefined;
  } else {
    const us = US_CLOCK.exec(written);
    if (!us) return null;
    let hour = Number(us[4] ?? 0);
    if (us[7]) {
      if (hour < 1 || hour > 12) return null;
      hour = (hour % 12) + (us[7].toUpperCase() === 'PM' ? 12 : 0);
    }
    parts = [Number(us[3]), Number(us[1]), Number(us[2]), hour, Number(us[5] ?? 0), Number(us[6] ?? 0)];
    timed = us[4] !== undefined;
  }
  const [year, month, day, hour, minute, second] = parts;
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || minute > 59 || second > 59) return null;
  const date = `${year}-${pad(month)}-${pad(day)}`;
  const wall = `${date}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
  if (offset) {
    const zone = offset === 'Z' ? 'Z' : offset.replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { clock: { time: new Date(`${wall}${zone}`).toISOString() }, date, timed };
  }
  return { clock: { local_time: wall }, date, timed };
}

/** The reply's waybill, written as a number is normalized. */
function waybillOf(value: unknown): string {
  const written = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : text(value, 40);
  return /^\d+$/.test(written) ? written.replace(/^0+(?=\d)/u, '') : written.toUpperCase();
}

/** Reads the error a 400 answer carries: an unknown number, else a refusal. */
export function parsePegasusRefusal(body: string): never {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} refused the lookup without a readable error`);
  }
  if (isRecord(reply) && text(reply.errorMessage, 200) === NOT_FOUND_MESSAGE) throw new NotFoundError(PROVIDER);
  throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
}

/** The shipment's notes newest first, staged by their wording, its status and scheduled delivery date, who signed and the weight. */
export function parsePegasusReply(body: string, raw: string): CarrierResult {
  const number = normalizePegasusNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const waybill = waybillOf(reply.housebill);
  if (!waybill) throw new SchemaError(PROVIDER, `${PROVIDER} returned a shipment without its waybill`);
  if (waybill !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered another shipment`);
  const notes = reply.trackingNotes ?? [];
  if (!Array.isArray(notes) || notes.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of notes`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const add = (clock: Pick<CarrierEvent, 'time' | 'local_time'>, description: string) => {
    const key = JSON.stringify([clock, description]);
    if (seen.has(key)) return;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...clock, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  };
  for (const note of notes) {
    if (!isRecord(note)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid note`);
    const description = textFromHtml(note.note, 300);
    if (!description) continue;
    const when = readClock(note.eventDate);
    if (!when?.timed) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid note time`);
    add(when.clock, description);
  }
  // The page shows the delivery's time beside the history; it stands as a scan when no note says so.
  const podTime = reply.podDateTime == null || reply.podDateTime === '' ? null : readClock(reply.podDateTime);
  if (!podTime?.timed && reply.podDateTime != null && reply.podDateTime !== '') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid delivery time`);
  if (podTime?.timed && !events.some((event) => event.stage === 'delivered')) add(podTime.clock, 'Delivered');
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const status = text(reply.status, 120);
  const worded = status ? classifyWording(status, 'in_transit') : null;
  const lead = worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? text(reply.podName, 120) : '';
  const kilograms = typeof reply.weight === 'number' ? reply.weight * (KILOGRAMS[text(reply.weightUnit, 8).toUpperCase()] ?? 0) : 0;
  const scheduled = stage === 'delivered' || reply.scheduledDateTime == null || reply.scheduledDateTime === '' ? null : readClock(reply.scheduledDateTime);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: status || latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: scheduled?.date ?? null,
    ...(/\p{L}/u.test(signer) ? { signed_by: signer } : {}),
    ...(kilograms > 0 ? { weight_kg: Math.round(kilograms * 1000) / 1000 } : {}),
    events,
  };
}
