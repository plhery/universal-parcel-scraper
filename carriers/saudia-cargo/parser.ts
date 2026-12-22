/**
 * The lookup of SAL Saudi Logistics Services, the handler of Saudia's cargo at the Saudi airports, sal.sa/TrackShipment/TrackingApi,
 * which its tracking page asks. The reply holds a JSON text in `message`: the waybill's total and its `Parts`, one for
 * each separate delivery, whose `Events` carry a Cargo-IMP code, the handler's sentence, the flight, the pieces and
 * the airport with its clock.
 */
import { IndeterminateError, InvalidInputError, NotFoundError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import type { CarrierResult } from '../../core/result/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { airportTimeZone } from '../../places/index.js';
import { joinParts, waybillHistory, type WaybillMove } from '../biman-bangladesh/champHistory.js';
import { saudiaStage } from './status.js';

export const PROVIDER = 'saudia-cargo';
const NAME = 'Saudia Cargo';
const ZONE = 'Asia/Riyadh';
const MAX_ROWS = 500;
// "10/22/2026 10:27:00 PM", the airport's wall clock.
const CLOCK = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):([0-5]\d):([0-5]\d) (AM|PM)$/;
// The milestones of a flight; an acceptance names the flight it was booked on.
const ON_FLIGHT = new Set(['MAN', 'FOW', 'DEP', 'ARR', 'DIS', 'RCF', 'FIW']);

const text = (value: unknown, max = 200): string => (typeof value === 'string' ? clean(value, max) : '');
const amount = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);

/** A Saudia air waybill as the lookup takes it, 065-12345675: the prefix may be left out, and the serial ends with its check digit. */
export function saudiaWaybill(raw: string): string {
  const [, serial = ''] = /^(?:065)?(\d{8})$/.exec(typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]/g, '') : '') ?? [];
  if (!hasMod7CheckDigit(serial)) throw new InvalidInputError(PROVIDER, `Enter a ${NAME} air waybill: 065, then eight digits`);
  return `065-${serial}`;
}

function wallClock(value: unknown): string {
  const [, month = '', day = '', year = '', hour = '', minute = '', second = '', half = ''] = CLOCK.exec(text(value, 40)) ?? [];
  const clock = `${String(Number(hour) % 12 + (half === 'PM' ? 12 : 0)).padStart(2, '0')}:${minute}:${second}`;
  const local = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T${clock}`;
  return Number(hour) >= 1 && Number(hour) <= 12 && isoTime(local, 'UTC') ? local : '';
}

/** One event, with its instant to order it among those of other deliveries and airports. */
function readEvent(value: unknown): WaybillMove & { instant: number } {
  const row = isRecord(value) ? value : {};
  const code = text(row.Status, 10).toUpperCase(), wording = text(row.Message), local = wallClock(row.DateTime_LT), airport = text(row.Airport, 10).toUpperCase();
  if (!local || (!code && !wording)) throw new SchemaError(PROVIDER, `${NAME} returned an invalid tracking event`);
  const flight = /^[A-Z0-9]{2}\d{1,4}[A-Z]?$/.exec(text(row.Carrier, 5) + text(row.Flight_Number, 8))?.[0];
  const stage = saudiaStage(code), count = amount(row.Pieces), station = /^[A-Z]{3}$/.test(airport) ? airport : '';
  return {
    sequence: 0, instant: isoTime(local, (station && airportTimeZone(station)) || ZONE)?.timestamp ?? 0,
    ...(stage ? { stage } : {}), ...(code === 'DEP' ? { kind: 'departure' as const } : {}), ...(count ? { pieces: { whole: false, count } } : {}),
    event: {
      local_time: local, description: `${wording || code}${flight && ON_FLIGHT.has(code) ? `, flight ${flight}` : ''}`,
      ...(station ? { location: station } : {}), ...(code ? { provider_code: code } : {}),
    },
  };
}

/** Reads the lookup's reply for one waybill. */
export function parseSaudia(body: string, waybill: string): CarrierResult {
  const invalid = (cause?: unknown): never => { throw new SchemaError(PROVIDER, `${NAME} returned an invalid tracking reply`, { cause }); };
  const json = (value: string): unknown => { try { return JSON.parse(value); } catch (cause) { return invalid(cause); } };
  const reply = json(body);
  if (!isRecord(reply) || typeof reply.message !== 'string') return invalid();
  if (reply.success === false) throw new IndeterminateError(PROVIDER, `${NAME} did not run the lookup`);
  const shipment = json(reply.message);
  if (reply.success !== true || !isRecord(shipment) || !Array.isArray(shipment.Parts)) return invalid();
  if (shipment.Awb !== waybill) throw new IndeterminateError(PROVIDER, `${NAME} answered for another waybill`);
  if (!shipment.Parts.length && shipment.Origin === null) throw new NotFoundError(PROVIDER, `${NAME} does not hold this waybill`);
  const values = shipment.Parts.flatMap((part): unknown[] => (isRecord(part) && Array.isArray(part.Events) ? part.Events : invalid()));
  if (values.length > MAX_ROWS) return invalid();
  if (!values.length) throw new NoHistoryError(PROVIDER, `${NAME} lists the waybill without events`, { reason: 'listed' });

  const moves = values.map(readEvent).sort((a, b) => a.instant - b.instant).map((move, sequence) => ({ ...move, sequence }));
  const weight = amount(shipment.TotalWeight), zone = airportTimeZone(text(shipment.Destination, 10).toUpperCase());
  return {
    ...waybillHistory(joinParts(moves), amount(shipment.TotalPieces)), ...(weight ? { weight_kg: weight } : {}),
    // The handler works at the Saudi airports: the scans of another country's are missing.
    ...(zone && zone !== ZONE ? { history_truncated: true } : {}),
  };
}
