import { DateTime } from 'luxon';
import { IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { isRecord } from '../../core/types.js';

export const provider = 's7-cargo';

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.replace(/\s+/g, ' ').trim() : undefined;

/**
 * The tracking page shows each stage's date under "Указано местное время" (local time shown), so a date
 * without an offset is the station's wall clock. An offset the reply states is kept.
 */
function readDate(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  const wall = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(raw);
  if (wall) return { local_time: `${wall[1]}T${wall[2]}` };
  const stated = DateTime.fromISO(raw, { setZone: true });
  return stated.isValid && /(?:Z|[+-]\d{2}:?\d{2})$/.test(raw) ? { time: stated.toISO({ suppressMilliseconds: true }) } : undefined;
}

function readStage(row: unknown): CarrierEvent | undefined {
  if (!isRecord(row)) return undefined;
  const description = text(row.status);
  if (!description) return undefined;
  const city = text(row.city);
  const iata = text(row.iata);
  const location = city && iata ? `${city} (${iata})` : city ?? iata;
  return { description, ...(location && { location }), ...readDate(row.date) };
}

/** The waybill's weight, which the page writes in kilograms on each stage: only when every stage that has one gives the same. */
function weightOf(stages: readonly unknown[]): number | undefined {
  const weights = new Set(stages.map((stage) => (isRecord(stage) ? Number(stage.weight ?? 0) : 0)).filter((weight) => weight > 0));
  return weights.size === 1 ? [...weights][0] : undefined;
}

const digits = (value: string) => value.replace(/\D/g, '');

/** Reads `GET /api/cargo-tracking/421-<serial>`; an empty reply is S7 Cargo's answer for a waybill it does not know. */
export function parseTracking(body: string, awb: string): CarrierResult {
  if (!body.trim()) throw new NotFoundError(provider, 'S7 Cargo has no information for this air waybill');
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch (cause) {
    throw new SchemaError(provider, 'S7 Cargo returned unreadable tracking JSON', { cause });
  }
  if (data === null) throw new NotFoundError(provider, 'S7 Cargo has no information for this air waybill');
  if (!isRecord(data) || !Array.isArray(data.stages)) throw new SchemaError(provider, 'S7 Cargo omitted the waybill stages');
  const number = text(data.number);
  if (!number || digits(number) !== digits(awb)) {
    throw new IndeterminateError(provider, 'S7 Cargo did not confirm the requested air waybill');
  }
  // The page highlights the first stage as the latest one.
  const events = data.stages.map(readStage).filter((event): event is CarrierEvent => event !== undefined);
  const current = events[0];
  if (!current) throw new IndeterminateError(provider, 'S7 Cargo listed the air waybill without stages', { reason: 'listed' });
  const weight = weightOf(data.stages);
  return {
    status: 'unknown',
    last_status_text: current.description ?? null,
    ...(current.time && { last_update: current.time }),
    ...(current.local_time && { last_update_local: current.local_time }),
    ...(weight && { weight_kg: weight }),
    events,
  };
}
