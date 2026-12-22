/**
 * Qantas Freight's online tracking. The page at freight.qantas.com posts `["081-<serial>"]` to
 * `/freight-tracking/tracking/public/trackshipments`, which answers one item a waybill: `shipmentSummary` (the waybill,
 * its airports, stated pieces and weight, product, consignee and shipper) and `shipmentHistory`, its milestones oldest
 * first. Each has a Cargo-IMP code, Qantas's wording for it, the station's airport code, a time with the station's
 * offset and the flight, and repeats for each flight a booking names. An unknown waybill gets `shipmentError` instead.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { withTieOrder } from '../../core/result/order.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap } from './status.js';

export const PROVIDER = 'Qantas Freight';
export const QANTAS_MAX_BYTES = 2 * 1024 * 1024;
const PREFIX = '081';
const MAX_ROWS = 600;
/** Stages that end the trip only at the waybill's destination. */
const ARRIVAL_STAGES = new Set<Stage>(['ready_for_pickup', 'delivered']);
/** The code of a booking, which an office can make far from the goods. */
const BOOKING = 'BKD';
const RETURN_STAGE = 'STAGE_RETURN_TO_SHIPPER';

const text = (value: unknown, max = 120): string => (typeof value === 'string' ? clean(value, max) : '');
const airport = (value: unknown): string => {
  const code = text(value, 10).toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : '';
};
const count = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0);

/** Qantas's IATA prefix 081 and an eight-digit serial with its check digit, hyphenated as the tracker asks. */
export function normalizeQantasWaybill(raw: string): string {
  const compact = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]/g, '') : '';
  const [, serial = ''] = /^(?:081)?(\d{8})$/.exec(compact) ?? [];
  if (!serial || !hasMod7CheckDigit(serial)) {
    throw new InvalidInputError(PROVIDER, 'Enter a Qantas Freight air waybill beginning with 081');
  }
  return `${PREFIX}-${serial}`;
}

interface Row { event: CarrierEvent; pieces: number; booking: boolean; deliveredTo: string; flights: string[] }

function readRow(row: unknown): Row {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid milestone`);
  const code = text(row.eventType, 10).toUpperCase();
  const wording = text(row.eventName);
  const time = explicitOffsetTime(row.transactionDate);
  if (!wording || !time) throw new SchemaError(PROVIDER, `${PROVIDER} returned an incomplete milestone`);
  const station = airport(row.airportCode);
  const stage = row.stageCode === RETURN_STAGE ? 'returned' : statusMap.stage(code || null, wording.toLowerCase());
  // A milestone without a flight or details can hold the text "{}" in their place.
  const flight = isRecord(row.flightDetails) ? text(row.flightDetails.flightNumber, 10) : '';
  return {
    event: {
      description: wording, time: time.iso,
      ...(code ? { provider_code: code } : {}),
      ...(station ? { location: station } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
    },
    pieces: count(row.pieces),
    booking: code === BOOKING,
    deliveredTo: isRecord(row.eventDetails) ? text(row.eventDetails.deliveredTo) : '',
    flights: flight ? [flight] : [],
  };
}

function leaveUnstaged(event: CarrierEvent): void {
  delete event.stage;
  delete event.stage_source;
}

/** The milestones oldest first, one for the flights of one booking or movement. */
function readRows(history: readonly unknown[]): Row[] {
  const rows = new Map<string, Row>();
  const repeated = new Set<string>();
  for (const raw of history) {
    const whole = JSON.stringify(raw);
    if (repeated.has(whole)) continue;
    repeated.add(whole);
    const row = readRow(raw);
    const { provider_code, description, time, location } = row.event;
    const key = JSON.stringify([provider_code, description, time, location]);
    const held = rows.get(key);
    if (!held) {
      rows.set(key, row);
      continue;
    }
    held.pieces += row.pieces;
    held.deliveredTo ||= row.deliveredTo;
    for (const flight of row.flights) if (!held.flights.includes(flight)) held.flights.push(flight);
  }
  return [...rows.values()].sort((a, b) => Date.parse(a.event.time!) - Date.parse(b.event.time!));
}

/** The waybill's milestones, newest first, or the error the tracker's answer stands for. */
export function parseQantasReply(body: string, raw: string): CarrierResult {
  const number = normalizeQantasWaybill(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  const item: unknown = Array.isArray(reply) && reply.length === 1 ? reply[0] : undefined;
  if (!isRecord(item)) throw new SchemaError(PROVIDER, `${PROVIDER} omitted the air waybill`);
  if (isRecord(item.shipmentError)) {
    const message = text(item.shipmentError.errorMessage, 300);
    if (text(item.shipmentError.awb, 20) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another air waybill`);
    if (/^AWB data not found$/i.test(message)) throw new NotFoundError(PROVIDER);
    if (/^Invalid format\b/i.test(message)) throw new InvalidInputError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  const summary = item.shipmentSummary;
  if (!isRecord(summary) || !Array.isArray(item.shipmentHistory) || item.shipmentHistory.length > MAX_ROWS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid air waybill`);
  }
  if (text(summary.awb, 20) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} returned another air waybill`);
  const rows = readRows(item.shipmentHistory);
  if (!rows.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  const destination = airport(summary.destination);
  const stated = count(summary.statedPieces);
  let at = airport(summary.origin);
  let staged = false;
  let moved = false;
  let collected = 0;
  let delivery: Row | undefined;
  for (const row of rows) {
    const { event } = row;
    // A booking made at another office is not a place the goods were at; its time carries that office's offset.
    if (row.booking) {
      if (event.location !== at) delete event.location;
      if (moved) leaveUnstaged(event);
      else if (!staged) Object.assign(event, { stage: 'registered', stage_source: 'carrier_map' });
    } else {
      at = event.location ?? at;
      moved ||= event.stage !== undefined && event.stage !== 'registered';
    }
    staged ||= event.stage !== undefined;
    if (event.stage && ARRIVAL_STAGES.has(event.stage as Stage) && destination && event.location && event.location !== destination) {
      event.stage = 'in_transit';
    }
    if (event.stage === 'delivered') {
      // The pieces of a split shipment can be collected apart: the last collection delivers it.
      collected += row.pieces;
      if (stated && row.pieces && collected < stated) event.stage = 'in_transit';
      else delivery = row;
    }
    if (row.flights.length) event.description = `${event.description} (${row.flights.join(', ')})`;
  }
  const events = rows.map(({ event }) => event).reverse();
  withTieOrder(events);

  // A milestone written after the collection does not take it back.
  const leading = delivery?.event ?? leadingScan(events, statusMap);
  const stage = leading?.stage as Stage | undefined;
  const shown = delivery?.event ?? events[0]!;
  const units = isRecord(item.unitOfMeasures) ? item.unitOfMeasures : {};
  const weight = units.weight === 'kg' ? Number(text(summary.statedWeight, 20)) : 0;
  const [receiver, sender, service] = [text(summary.consigneeName), text(summary.shipperName), text(summary.productDisplayName, 80)];
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: shown.description!,
    ...(shown.provider_code ? { provider_code: shown.provider_code } : {}),
    last_update: shown.time!,
    expected_delivery: null,
    ...(delivery ? { delivered_at: delivery.event.time! } : {}),
    ...(delivery?.deliveredTo ? { signed_by: delivery.deliveredTo } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(service ? { service_name: service } : {}),
    ...(weight > 0 ? { weight_kg: weight } : {}),
    events,
  };
}
