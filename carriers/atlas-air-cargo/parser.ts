/**
 * Atlas Air's tracker on jumpseat.atlasair.com, which also serves Polar Air Cargo. Its page reads
 * `tracktraceapi/api/FreightContProvdr/GetFrieghtDtlByAwbNo?prfx=<prefix>&serial=<serial>`, which answers the
 * waybill (`AirwyBill`), its origin, destination and pieces, and its rows (`LstFrieghtDtlEnhanced`): the
 * booked flights (`BKD`) and the statuses by Cargo-IMP code (`Status`), each with its flight type (`T` for a
 * truck), airline and flight number, leg (`Origin`, `Destination`), pieces and time (`DtTime`, shown as
 * `DtTimeStr`). A waybill it does not hold comes back with a null waybill and no rows.
 *
 * The rows come grouped by status code, as the page lists them, rather than in the order they happened. Their
 * times carry no offset: each is the station's wall clock.
 */
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, explicitOffsetTime, timeZoneCountry } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { airportTimeZone } from '../../places/index.js';
import { atlasStage, atlasWording } from './status.js';

export const PROVIDER = 'Atlas Air';
// A waybill's reply is a few kilobytes.
export const ATLAS_MAX_BYTES = 512 * 1024;
/** The waybill prefixes the tracker serves: 369 for Atlas Air, 403 for Polar Air Cargo. */
export const ATLAS_PREFIXES = ['369', '403'] as const;

const MAX_ROWS = 500;
const CODE = /^[A-Z]{3}$/;
// "2026-03-03T01:10:00", with optional fractions and offset, as the service writes a .NET date.
const ISO_CLOCK = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;
// "03MAR26 01:10", as the page's script once formatted the same time.
const SHOWN_CLOCK = /^(\d{1,2})([A-Z]{3})(\d{2}|\d{4})\s+(\d{1,2}):(\d{2})$/i;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha|awswaf|access denied|request blocked/i;
// Codes whose station is the leg's destination, as the page shows them; the others are at its origin.
const AT_DESTINATION = new Set(['RCT', 'RCF', 'NFD', 'DLV', 'ARR']);
// Codes the page shows with the airline and leg rather than the flight.
const HAND_OVERS = new Set(['RCT', 'TFD']);
// Codes the page shows with their station alone.
const AT_STATION = new Set(['RCS', 'FOH', 'NFD', 'DLV']);
// The stages that hold only at the waybill's destination; elsewhere the shipment is still on its way.
const ARRIVAL_STAGES = new Set<Stage>(['ready_for_pickup', 'delivered']);
// How far along each stage the map yields is.
const PROGRESS: Partial<Record<Stage, number>> = { accepted: 1, in_transit: 2, ready_for_pickup: 3, delivered: 4 };

/**
 * The whole waybill, as the tracker asks for it: its prefix, 369 or 403, and an eight-digit serial ending in
 * its check digit, the first seven digits' remainder by seven.
 */
export function normalizeAtlasWaybill(raw: string): { prefix: string; serial: string } {
  const trimmed = typeof raw === 'string' && raw.length <= 64 ? raw.trim() : '';
  const digits = /^[\d\s-]+$/.test(trimmed) ? trimmed.replace(/[\s-]/g, '') : '';
  const prefix = digits.slice(0, 3), serial = digits.slice(3);
  if (digits.length !== 11 || !(ATLAS_PREFIXES as readonly string[]).includes(prefix) || !hasMod7CheckDigit(serial)) {
    throw new InvalidInputError(PROVIDER, 'Enter an Atlas Air or Polar Air Cargo air waybill: 369 or 403, then eight digits');
  }
  return { prefix, serial };
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

function text(value: unknown, max: number): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? clean(value, max) : invalid(`${PROVIDER} returned an invalid field`);
}

function count(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return invalid(`${PROVIDER} returned an invalid piece count`);
  return value > 0 ? value : null;
}

/** A wall clock from its parts, checked as a real day and time; null for none, as .NET's empty date. */
function wallClock(y: number, m: number, d: number, hour: string, minute: string, second = '00'): string | null {
  const day = y >= 2000 && y <= 2100 ? calendarDay(y, m, d) : null;
  if (!day || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  return `${day}T${hour.padStart(2, '0')}:${minute}:${second}`;
}

/** A status's time: the station's wall clock, or an instant when the service states its offset. */
function clockOf(row: Record<string, unknown>): Pick<CarrierEvent, 'time' | 'local_time'> {
  const iso = ISO_CLOCK.exec(text(row.DtTime, 40));
  if (iso) {
    const wall = wallClock(Number(iso[1]), Number(iso[2]), Number(iso[3]), iso[4]!, iso[5]!, iso[6]);
    if (wall && iso[7]) {
      const instant = explicitOffsetTime(text(row.DtTime, 40));
      if (instant) return { time: instant.iso };
    } else if (wall) return { local_time: wall };
  }
  const shown = SHOWN_CLOCK.exec(text(row.DtTimeStr, 40));
  const month = shown ? MONTHS.indexOf(shown[2]!.toUpperCase()) + 1 : 0;
  const wall = shown ? wallClock(shown[3]!.length === 2 ? 2000 + Number(shown[3]) : Number(shown[3]), month, Number(shown[1]), shown[4]!, shown[5]!) : null;
  return wall ? { local_time: wall } : invalid(`${PROVIDER} returned an invalid status time`);
}

interface Status { event: CarrierEvent & { description: string }; code: string; pieces: number | null; index: number }

/** A status's wall clock, which an instant the service states keeps in front of its offset. */
const wallClockOf = (status: Status): string => (status.event.time ?? status.event.local_time ?? '').slice(0, 19);

/** One status row as the page shows it: its wording, flight or hand-over, station and the share of the pieces. */
function statusOf(row: Record<string, unknown>, index: number, total: number | null, destination: string): Status {
  const code = text(row.Status, 8).toUpperCase();
  const truck = text(row.FlightType, 4).toUpperCase() === 'T';
  const airline = text(row.Carrier, 8), flight = `${airline}${text(row.FlightNo, 12)}`;
  const from = text(row.Origin, 8), to = text(row.Destination, 8);
  const pieces = count(row.Pieces);
  const leg = from && to ? `${from}-${to}` : '';
  const detail = AT_STATION.has(code) ? '' : [HAND_OVERS.has(code) ? airline : flight, leg].filter(Boolean).join(' ');
  const part = pieces !== null && total !== null && pieces < total ? ` (${pieces} of ${total} pieces)` : '';
  const location = AT_DESTINATION.has(code) ? to : from;
  let stage = atlasStage(code);
  // A pickup notice or a delivery away from the waybill's destination is a step on the way.
  if (stage && ARRIVAL_STAGES.has(stage) && destination && location && location !== destination) stage = 'in_transit';
  return {
    code, pieces, index,
    event: { ...clockOf(row), description: `${atlasWording(code, truck) ?? code}${detail ? ` ${detail}` : ''}${part}`,
      ...(location ? { location } : {}), provider_code: code, ...(stage ? { stage, stage_source: 'carrier_map' } : {}) },
  };
}

/**
 * Reads the service's reply for one waybill. Booked flights are no scans; an acceptance from another
 * airline right after the acceptance at the waybill's origin repeats it, and the page leaves it out too.
 * The trucking companies and their addresses, weights, unit load devices and house waybill counts stay
 * behind.
 */
export function parseAtlasReply(body: string, raw: string): CarrierResult {
  const { prefix, serial } = normalizeAtlasWaybill(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    return invalid(`${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) return invalid(`${PROVIDER} returned an invalid reply`);
  const rows = reply.LstFrieghtDtlEnhanced ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(isRecord)) return invalid(`${PROVIDER} returned an invalid list of statuses`);
  const waybill = text(reply.AirwyBill, 20).replace(/\D/g, '');
  if (!waybill && rows.length === 0) throw new NotFoundError(PROVIDER, `${PROVIDER} has no shipment under this air waybill`);
  if (waybill !== `${prefix}${serial}` && waybill !== serial) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another air waybill`);

  const origin = text(reply.Origin, 8), destination = text(reply.Destination, 8);
  const total = count(reply.Pieces);
  const statuses: Status[] = [];
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    const code = text(row.Status, 8).toUpperCase();
    if (!CODE.test(code)) invalid(`${PROVIDER} returned an invalid status code`);
    if (code === 'BKD') return;
    const previous = rows[index - 1];
    if (code === 'RCT' && previous && text(previous.Status, 8).toUpperCase() === 'RCS' && origin && text(previous.Origin, 8) === origin) return;
    const status = statusOf(row, index, total, destination);
    const key = JSON.stringify([status.event.time, status.event.local_time, status.event.description, status.event.location]);
    if (seen.has(key)) return;
    seen.add(key);
    statuses.push(status);
  });
  if (statuses.length === 0) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the air waybill without a status`, { reason: 'listed' });

  // Newest first by the stations' wall clocks, which is as near as the reply comes: it groups its rows by code. Statuses
  // stamped alike keep the reply's order.
  const done = statuses.sort((a, b) => wallClockOf(b).localeCompare(wallClockOf(a)) || b.index - a.index);
  // The furthest stage leads, as a station can stamp an arrival after the pickup notice it led to. A waybill delivered
  // in parts is delivered once its delivered pieces reach its total; until then its furthest other stage leads.
  const deliveries = done.filter((status) => status.event.stage === 'delivered');
  const whole = deliveries.some((status) => status.pieces === null || total === null || status.pieces >= total)
    || (total !== null && deliveries.reduce((sum, status) => sum + (status.pieces ?? 0), 0) >= total);
  const partial = !whole && done.some((status) => status.event.stage && status.event.stage !== 'delivered');
  const current = done.reduce<Stage | undefined>((furthest, status) => {
    const stage = status.event.stage as Stage | undefined;
    if (!stage || (stage === 'delivered' && partial)) return furthest;
    return furthest && (PROGRESS[furthest] ?? 0) >= (PROGRESS[stage] ?? 0) ? furthest : stage;
  }, undefined);
  const newest = done[0]!.event;
  // The page heads the same weight "Weight(kg)" in its flight and container tables.
  const weight = typeof reply.Weight === 'number' && Number.isFinite(reply.Weight) && reply.Weight > 0 ? reply.Weight : null;
  const country = destination ? timeZoneCountry(airportTimeZone(destination) ?? '') : null;
  return {
    status: current ? languageStageStatus(current) : 'unknown',
    ...(current ? { current_stage: current, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest.description,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    ...(weight !== null ? { weight_kg: weight } : {}),
    ...(country ? { destination_country: country } : {}),
    events: done.map((status) => status.event),
  };
}
