/**
 * Avianca Cargo's e-Tracking, cargoapps.aviancacargo.com/#/e-tracking. The page's script asks `GetTrackingAwb` for one
 * waybill and gets its summary (airports, pieces, weight, booked flights) and its milestones, each with a wording, a
 * station's airport code, a flight, pieces and a time with the station's offset. The reply holds the milestones twice:
 * the newest of each kind, and all of them.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { withTieOrder } from '../../core/result/order.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime, timeZoneCountry } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { airportTimeZone } from '../../places/index.js';
import { aviancaStatus, statusMap } from './status.js';

export const PROVIDER = 'Avianca Cargo';
export const AVIANCA_MAX_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 600;
/** Avianca, Tampa Cargo, TACA and LACSA, whose waybills the group's cargo airline carries. */
const WAYBILL = /^(134|729|202|133)(\d{8})$/;
/** States of the papers, which the cargo system writes again each time an office saves them. */
const PAPERS: ReadonlySet<string | undefined> = new Set(['BKD', 'MAN']);

const text = (value: unknown, max = 120): string => (typeof value === 'string' ? clean(value, max) : '');
const airport = (value: unknown): string => {
  const code = text(value, 10).toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : '';
};
const pieces = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) ? value : 0);

/** A group airline's prefix and an eight-digit serial with its check digit, hyphenated as the tracker asks for it. */
export function normalizeAviancaWaybill(raw: string): string {
  const compact = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]/g, '') : '';
  const [, prefix = '', serial = ''] = WAYBILL.exec(compact) ?? [];
  if (!serial || !hasMod7CheckDigit(serial)) {
    throw new InvalidInputError(PROVIDER, 'Enter an Avianca Cargo air waybill beginning with 134, 729, 202 or 133');
  }
  return `${prefix}-${serial}`;
}

interface Row { event: CarrierEvent; at: number; pieces: number; flight: string }

function readRow(row: unknown): Row {
  const wording = isRecord(row) ? text(row.status) : '';
  const time = isRecord(row) ? explicitOffsetTime(row.transaction_date) : null;
  if (!isRecord(row) || !wording || !time) throw new SchemaError(PROVIDER, `${PROVIDER} returned an incomplete milestone`);
  const station = airport(row.airport_code);
  const { code, staged } = aviancaStatus(wording);
  return {
    event: { description: wording, time: time.iso, ...(code ? { provider_code: code } : {}), ...(station ? { location: station } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) },
    at: Date.parse(time.iso), pieces: pieces(row.pieces), flight: text(row.flight_number, 12),
  };
}

const alike = (a: Row, b: Row): boolean => a.event.description === b.event.description && a.event.location === b.event.location && a.flight === b.flight;

/** The milestones that stand, oldest first. */
function readRows(list: unknown): Row[] {
  if (!Array.isArray(list) || list.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const rows: Row[] = [];
  for (const row of list.map(readRow).sort((a, b) => a.at - b.at)) {
    if (row.pieces < 0) {
      // A negative count of pieces takes an earlier scan back.
      const withdrawn = [...rows].reverse().find((held) => alike(held, row) && held.pieces === -row.pieces);
      if (withdrawn) rows.splice(rows.indexOf(withdrawn), 1);
      continue;
    }
    const last = rows.at(-1);
    if (last && alike(last, row) && (last.at === row.at || PAPERS.has(row.event.provider_code))) rows.pop();
    rows.push(row);
  }
  return rows;
}

/** The waybill's record in the reply, or the error the reply stands for. */
function readRecord(body: string): Record<string, unknown> {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  const verdict = isRecord(reply) && isRecord(reply.responseDto) ? reply.responseDto : undefined;
  if (!isRecord(reply) || !verdict) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const message = text(verdict.message, 300);
  if (/rate limit/i.test(message)) throw new RateLimitedError(PROVIDER);
  // The tracker's script reads a warning, and either of these messages, as a waybill that was not found.
  if (verdict.response === 'WARNING' || /no results|no encontrado/i.test(message)) throw new NotFoundError(PROVIDER);
  // An unknown waybill gets "La consulta genero un error", the query's own failure, so it does not say which.
  if (verdict.response !== 'OK') throw new IndeterminateError(PROVIDER, `${PROVIDER} could not get the air waybill, unknown or failed`);
  const list = reply.businessDto;
  if (!Array.isArray(list)) throw new SchemaError(PROVIDER, `${PROVIDER} omitted the air waybill`);
  if (!list.length || (isRecord(list[0]) && !list[0].shipment_summary && !list[0].shipment_summary_complete)) throw new NotFoundError(PROVIDER);
  if (list.length > 1 || !isRecord(list[0])) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid air waybill`);
  return list[0];
}

/** The waybill's milestones, newest first, or the error the tracker's answer stands for. */
export function parseAviancaReply(body: string, raw: string): CarrierResult {
  const number = normalizeAviancaWaybill(raw);
  const record = readRecord(body);
  const summary = record.shipment_summary_complete ?? record.shipment_summary;
  if (!isRecord(summary)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid air waybill`);
  if (text(summary.awb, 20) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} returned another air waybill`);
  const complete = record.shipment_history_complete;
  const whole = Array.isArray(complete) && complete.length > 0;
  const rows = readRows((whole ? complete : record.shipment_history) ?? []);
  if (!rows.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  const destination = airport(summary.destination);
  // The short list has the last collection alone, whose pieces need not be all of them.
  const stated = whole ? pieces(summary.stated_pieces) : 0;
  let place = airport(summary.origin);
  let held: Stage | undefined;
  let collected = 0;
  let delivery: Row | undefined;
  for (const row of rows) {
    const { event } = row;
    if (row.flight) event.description = `${event.description} (${row.flight})`;
    if (event.provider_code === 'BKD') {
      // A booking names the airport the flight leaves from, which is not a place the goods were at, and one made
      // once the goods are handed over moves nothing: it keeps the stage they are at.
      if (event.location !== place) delete event.location;
      if (held) Object.assign(event, { stage: held, stage_source: 'none' });
      continue;
    }
    if (event.provider_code !== 'MAN') place = event.location ?? place;
    if (event.stage === 'delivered' || event.stage === 'ready_for_pickup') {
      if (destination && event.location && event.location !== destination) event.stage = 'in_transit';
    }
    if (event.stage === 'delivered') {
      // The pieces of a split shipment can be collected apart: the last collection delivers it.
      collected += row.pieces;
      if (stated > 0 && row.pieces && collected < stated) event.stage = 'in_transit';
      else delivery = row;
    }
    held = (event.stage as Stage | undefined) ?? held;
  }
  const events = rows.map(({ event }) => event).reverse();
  withTieOrder(events);

  // The papers can be handed over after the goods, which does not take the delivery back.
  const leading = delivery?.event ?? leadingScan(events.filter(({ stage_source: source }) => source !== 'none'), statusMap);
  const stage = leading?.stage as Stage | undefined;
  const shown = delivery?.event ?? events[0]!;
  const unit = isRecord(summary.unit_of_measure) ? summary.unit_of_measure.weight : undefined;
  const country = destination ? timeZoneCountry(airportTimeZone(destination) ?? '') : null;
  const weight = unit === 'K' && typeof summary.stated_weight === 'number' ? summary.stated_weight : 0;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: leading!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: shown.description!,
    ...(shown.provider_code ? { provider_code: shown.provider_code } : {}),
    last_update: shown.time ?? null,
    expected_delivery: null,
    ...(delivery?.event.time ? { delivered_at: delivery.event.time } : {}),
    ...(weight > 0 ? { weight_kg: weight } : {}),
    ...(country ? { destination_country: country } : {}),
    events,
  };
}
