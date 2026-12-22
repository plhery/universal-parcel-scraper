/**
 * Kuwait Airways' cargo lookup, services.kuwaitairways.com/cargo/api/GetCargoInfo/229/<serial>/en, which its tracking
 * page asks. `segments` lists the waybill's milestones, each with a Cargo-IMP code, its wording, the station's airport
 * code and clock, the flight, the pieces it moved and a sequence number. `routingBox` keeps two milestones a station
 * by the same sequence numbers.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import type { CarrierResult } from '../../core/result/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { stationClock, waybillHistory, type WaybillMove } from '../biman-bangladesh/champHistory.js';
import { kuwaitStage, kuwaitWording } from './status.js';

export const PROVIDER = 'kuwait-airways-cargo';
const NAME = 'Kuwait Airways Cargo';
const MAX_ROWS = 500;
// "31-OCT-26".
const DAY = /^(\d{1,2})-([A-Z])([A-Z]{2})-(\d{2})$/;

const text = (value: unknown, max = 120): string => (typeof value === 'string' ? clean(value, max) : '');
const pieces = (value: unknown): number => Number(/^\d{1,6}$/.exec(text(value, 20))?.[0] ?? 0);
const rows = (value: unknown): Record<string, unknown>[] => {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ROWS || !value.every(isRecord)) throw new SchemaError(PROVIDER, `${NAME} returned an invalid history`);
  return value;
};

/** The serial of a Kuwait Airways air waybill: its prefix 229, which may be left out, and eight digits with their check digit. */
export function kuwaitSerial(raw: string): string {
  const [, serial = ''] = /^(?:229)?(\d{8})$/.exec(typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]/g, '') : '') ?? [];
  if (!hasMod7CheckDigit(serial)) throw new InvalidInputError(PROVIDER, `Enter a ${NAME} air waybill: 229, then eight digits`);
  return serial;
}

function readMove(fields: { code: unknown; wording: unknown; flight?: unknown; day: unknown; clock: unknown; station: unknown; pieces: unknown; sequence: unknown }): WaybillMove {
  const code = text(fields.code, 10).toUpperCase(), wording = text(fields.wording), station = text(fields.station, 10).toUpperCase();
  const flight = /^[A-Z0-9]{2}\d{1,4}[A-Z]?$/.exec(text(fields.flight, 10))?.[0];
  const day = DAY.exec(text(fields.day, 20));
  const local = day && stationClock(/^(\d+) (\w+) (\d+) (\d{2}:\d{2})$/.exec(`${day[1]} ${day[2]}${day[3]!.toLowerCase()} 20${day[4]} ${text(fields.clock, 10)}`));
  if (!code || !wording || !local || typeof fields.sequence !== 'number' || !Number.isSafeInteger(fields.sequence)) {
    throw new SchemaError(PROVIDER, `${NAME} returned an invalid milestone`);
  }
  const stage = kuwaitStage(code), count = pieces(fields.pieces);
  const kind = code === 'BKD' ? 'booking' : code === 'DEP' ? 'departure' : undefined;
  return {
    sequence: fields.sequence, ...(stage ? { stage } : {}), ...(kind ? { kind } : {}), ...(count ? { pieces: { whole: false, count } } : {}),
    event: { local_time: local, description: flight && / flight$/i.test(wording) ? `${wording} ${flight}` : wording, ...(/^[A-Z]{3}$/.test(station) ? { location: station } : {}), provider_code: code },
  };
}

/** One milestone of several flight parts lists each part: they are one scan of all their pieces. */
function joinParts(moves: readonly WaybillMove[]): WaybillMove[] {
  const joined = new Map<string, WaybillMove>();
  for (const move of moves) {
    const key = JSON.stringify([move.event.provider_code, move.event.description, move.event.local_time, move.event.location]);
    const held = joined.get(key);
    if (held?.pieces && move.pieces) held.pieces = { whole: false, count: held.pieces.count + move.pieces.count };
    if (!held) joined.set(key, move);
  }
  return [...joined.values()];
}

/** Reads the lookup's reply for one serial. */
export function parseKuwait(body: string, serial: string): CarrierResult {
  let reply: unknown;
  try { reply = JSON.parse(body); } catch (cause) { throw new SchemaError(PROVIDER, `${NAME} returned invalid tracking JSON`, { cause }); }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${NAME} returned an invalid tracking reply`);
  const waybill = `229-${serial}`;
  if (reply.responseCode === '-1') {
    if (text(reply.responseText).startsWith(`Could not find AWB ${waybill}.`)) throw new NotFoundError(PROVIDER, `${NAME} does not hold this waybill`);
    throw new IndeterminateError(PROVIDER, `${NAME} could not look the waybill up`);
  }
  if (reply.responseCode !== '1') throw new SchemaError(PROVIDER, `${NAME} returned an unknown tracking answer`);
  if (reply.awbNo !== waybill) throw new IndeterminateError(PROVIDER, `${NAME} answered for another waybill`);

  const segments = rows(reply.segments).map((row) => readMove({ code: row.statusCode, wording: row.statusMessage, flight: row.flightNum,
    day: row.eventDate, clock: row.eventTime, station: row.flightAirPort, pieces: row.numPieces, sequence: row.sequenceNo }));
  const listed = new Set(segments.map((move) => move.sequence));
  // The box gives a milestone's pieces and weight for its wording, so the code gives the wording.
  const boxed = rows(reply.routingBox).flatMap((row) => ([1, 2] as const).flatMap((at) => {
    const sequence = row[`sequenceNo${at}`];
    if (!row[`eventDate${at}`] || !sequence || listed.has(sequence as number)) return [];
    return [readMove({ code: row[`statusCode${at}`], wording: kuwaitWording(text(row[`statusCode${at}`], 10)), day: row[`eventDate${at}`],
      clock: row[`eventTime${at}`], station: row.flightAirPort, pieces: row.pieces, sequence })];
  }));
  const moves = joinParts([...segments, ...boxed]);
  if (!moves.length) throw new NoHistoryError(PROVIDER, `${NAME} lists the waybill without milestones`, { reason: 'listed' });
  const weight = Number(/^\d{1,7}(?:\.\d{1,3})?$/.exec(text(reply.weight, 20))?.[0] ?? 0);
  return { ...waybillHistory(moves, pieces(reply.pieces)), ...(weight > 0 ? { weight_kg: weight } : {}) };
}
