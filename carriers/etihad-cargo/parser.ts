/**
 * The reply of Etihad Cargo's tracker, www.etihadcargo.com: one waybill with its pieces, weight, planned and flown
 * flights (`routing.line`), and its milestones (`segments.segment`), newest first, each with a Cargo-IMP code, its
 * wording, the station's airport code and clock, the flight and the pieces it moved. A flight states where its two
 * airports are.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import { eventPoint, type CarrierResult, type EventPoint } from '../../core/result/index.js';
import { plannedEvents } from '../../core/result/planned.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { joinParts, stationClock, waybillHistory, type WaybillMove } from '../biman-bangladesh/champHistory.js';
import { etihadStage } from './status.js';

export const PROVIDER = 'etihad-cargo';
export const NAME = 'Etihad Cargo';
const MAX_ROWS = 500;
/** How a milestone's wording and its flight are joined; "Shipment Received from Flight" ends with the word itself. */
const FLIGHT: Readonly<Record<string, string>> = { BKD: ' for flight', MAN: ' on flight', DEP: ' on flight', ARR: ' on flight', RCF: '' };

/** An Etihad air waybill as eleven digits: 607 and a serial of eight, the last its check digit. */
export function etihadWaybill(raw: string): string {
  const waybill = typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]/g, '') : '';
  if (!/^607\d{8}$/.test(waybill) || !hasMod7CheckDigit(waybill.slice(3))) {
    throw new InvalidInputError(PROVIDER, `Enter an ${NAME} air waybill: 607, then eight digits`);
  }
  return waybill;
}

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const text = (value: unknown, max = 120): string => (typeof value === 'string' ? clean(value, max) : '');
const amount = (value: unknown): number => Number(/^\d{1,7}(?:\.\d{1,3})?$/.exec(text(value, 20))?.[0] ?? 0);
const airport = (value: unknown): string => /^[A-Z]{3}$/.exec(text(value, 10))?.[0] ?? '';
const flightOf = (value: unknown): string => /^[A-Z0-9]{2}\d{1,4}[A-Z]?$/.exec(text(value, 10))?.[0] ?? '';

/** The rows of one of the reply's lists, which can give a lone row without its list. */
function rows(value: unknown): Record<string, unknown>[] {
  if (value === null || value === undefined || value === '') return [];
  const list: unknown[] = Array.isArray(value) ? value : [value];
  if (list.length > MAX_ROWS || !list.every(isRecord)) throw new SchemaError(PROVIDER, `${NAME} returned an invalid history`);
  return list;
}

/** A station's wall clock from "11-Sep-2026" and "15:56", or nothing. */
const clock = (day: unknown, time: unknown): string =>
  stationClock(/^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}:\d{2})$/.exec(`${text(day, 20).replaceAll('-', ' ')} ${text(time, 10)}`));

/** Where the flights' airports are, by code, as the milestones and the planned flights state it. */
function airportPoints(segments: readonly Record<string, unknown>[], lines: readonly Record<string, unknown>[]): Map<string, EventPoint> {
  const points = new Map<string, EventPoint>();
  const add = (code: unknown, latitude: unknown, longitude: unknown): void => {
    const point = eventPoint(latitude, longitude);
    if (airport(code) && point) points.set(airport(code), point);
  };
  for (const row of segments) { add(row.origin, row.originLat, row.originLong); add(row.dest, row.destLat, row.destLong); }
  for (const line of lines) { add(line.flightOrigin, line.originLat, line.originLong); add(line.flightDest, line.destLat, line.destLong); }
  return points;
}

/** The error a refused lookup stands for: "No records found" is a waybill the tracker does not hold. */
export function parseEtihadError(reply: unknown): Error | undefined {
  const errors = record(reply).apiErrors;
  return Array.isArray(errors) && errors.length === 1 && record(errors[0]).code === '2002'
    ? new NotFoundError(PROVIDER, `${NAME} does not hold this waybill`) : undefined;
}

/** Reads the tracker's reply for one waybill, eleven digits. */
export function parseEtihad(reply: unknown, waybill: string): CarrierResult {
  const awb = record(record(reply).response).awb;
  if (!isRecord(awb) || typeof awb.num !== 'string') throw new SchemaError(PROVIDER, `${NAME} returned an invalid tracking reply`);
  if (awb.num.replace('-', '') !== waybill) throw new IndeterminateError(PROVIDER, `${NAME} answered for another waybill`);
  const total = amount(awb.pieces), segments = rows(record(awb.segments).segment), lines = rows(record(awb.routing).line);
  const points = airportPoints(segments, lines);

  const moves = segments.map((segment, index): WaybillMove => {
    const code = text(segment.status, 10).toUpperCase(), wording = text(segment.statusCode), local = clock(segment.eventDate, segment.eventTime);
    if (!code || !wording || !local) throw new SchemaError(PROVIDER, `${NAME} returned an invalid milestone`);
    const flight = flightOf(segment.flightNum), stage = etihadStage(code), count = amount(segment.numPieces), location = airport(segment.airportCode);
    const point = points.get(location);
    const kind = code === 'BKD' ? 'booking' : code === 'DEP' ? 'departure' : undefined;
    return {
      sequence: segments.length - index, ...(stage ? { stage } : {}), ...(kind ? { kind } : {}),
      ...(count ? { pieces: { whole: total > 0 && count >= total, count } } : {}),
      event: { local_time: local, description: flight && FLIGHT[code] !== undefined ? `${wording}${FLIGHT[code]} ${flight}` : wording,
        ...(location ? { location } : {}), ...(point ? { point } : {}), provider_code: code },
    };
  });
  if (!moves.length) throw new NoHistoryError(PROVIDER, `${NAME} lists the waybill without milestones`, { reason: 'listed' });

  const history = waybillHistory(joinParts(moves), total);
  const arrived = history.current_stage === 'ready_for_pickup' || history.current_stage === 'delivered';
  // A flight's departure is an actual one ("A") once it has left.
  const planned = arrived ? [] : plannedEvents(lines.flatMap((line) => {
    const local = line.typeOfDepartureTime === 'A' ? '' : clock(line.departureDate, line.departureTime), flight = flightOf(line.flightNum);
    const [from, to] = [airport(line.flightOrigin), airport(line.flightDest)];
    return local && flight && from && to ? [{ local_time: local, description: `Flight ${flight} to ${to}`, location: from, stage: 'in_transit' as const }] : [];
  }));
  const weight = record(awb.unitMeasurements).weightUnit === 'K' ? amount(awb.weight) : 0;
  const product = text(awb.product, 80);
  return { ...history, ...(planned.length ? { planned_events: planned } : {}), ...(product ? { service_name: product } : {}), ...(weight > 0 ? { weight_kg: weight } : {}) };
}
