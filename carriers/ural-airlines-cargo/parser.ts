import { DateTime } from 'luxon';
import { IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { isRecord } from '../../core/types.js';
import { cargoImpStage } from './status.js';

export const provider = 'ural-airlines-cargo';

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.replace(/\s+/g, ' ').trim() : undefined;

const digits = (value: string) => value.replace(/\D/g, '');

function readPlace(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const iata = text(value.iata);
  const city = text(value.city_name) ?? text(value.cyrillic_city_name);
  return city && iata ? `${city} (${iata})` : city ?? iata;
}

/** `time_utc` is the scan's instant; `time_local` is only the station's wall clock, so it serves when the instant is missing. */
function readTime(row: Record<string, unknown>): Pick<CarrierEvent, 'time' | 'local_time'> | undefined {
  const utc = text(row.time_utc);
  const instant = utc ? DateTime.fromISO(utc, { zone: 'UTC' }) : undefined;
  if (instant?.isValid) return { time: instant.toUTC().toISO({ suppressMilliseconds: true }) };
  const wall = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(text(row.time_local) ?? '');
  return wall ? { local_time: `${wall[1]}T${wall[2]}` } : undefined;
}

function readMovement(row: unknown): CarrierEvent | undefined {
  if (!isRecord(row)) return undefined;
  const code = text(row.status_code)?.toUpperCase();
  const description = text(row.description) ?? text(row.description_cyrillic) ?? code;
  if (!description) return undefined;
  const stage = code ? cargoImpStage(code) : undefined;
  const location = readPlace(row.location);
  return {
    description,
    ...(code && { provider_code: code }),
    ...(stage && { stage, stage_source: 'carrier_map' }),
    ...(location && { location }),
    ...readTime(row),
  };
}

const order = (event: CarrierEvent) => event.time ?? event.local_time ?? '';

/** Reads `GET /api/cargo/262-<serial>` for the air waybill `awb`, answered with its HTTP status. */
export function parseTracking(body: string, awb: string, httpStatus = 200): CarrierResult {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch (cause) {
    throw new SchemaError(provider, 'Ural Airlines Cargo returned unreadable tracking JSON', { cause });
  }
  if (!isRecord(data)) throw new SchemaError(provider, 'Ural Airlines Cargo returned an unexpected reply');
  if (httpStatus === 404) {
    // The service's own 404 names the request it answers.
    if (data.status === 404 && typeof data.request === 'string' && data.request.includes(awb)) {
      throw new NotFoundError(provider, 'Ural Airlines Cargo has no record of this air waybill');
    }
    throw new SchemaError(provider, 'Ural Airlines Cargo answered 404 without naming the air waybill');
  }
  if (data.error !== undefined && data.error !== null) {
    throw new IndeterminateError(provider, 'Ural Airlines Cargo reported an error for the air waybill search');
  }
  const shipment = isRecord(data.data) ? data.data.shipment : undefined;
  if (!isRecord(shipment)) throw new SchemaError(provider, 'Ural Airlines Cargo omitted the shipment');
  const mawb = text(shipment.mawb);
  if (!mawb || digits(mawb) !== digits(awb)) {
    throw new IndeterminateError(provider, 'Ural Airlines Cargo did not confirm the requested air waybill');
  }
  const rows = Array.isArray(shipment.movements) ? shipment.movements : [];
  const events = rows
    .filter((row) => !isRecord(row) || row.mawb === undefined || (typeof row.mawb === 'string' && digits(row.mawb) === digits(awb)))
    .map(readMovement)
    .filter((event): event is CarrierEvent => event !== undefined)
    .sort((a, b) => order(b).localeCompare(order(a)));
  const current = events[0];
  if (!current) throw new IndeterminateError(provider, 'Ural Airlines Cargo listed the air waybill without movements', { reason: 'listed' });
  const stage = current.provider_code ? cargoImpStage(current.provider_code) : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && { current_stage: stage, current_stage_source: 'carrier_map' }),
    last_status_text: current.description ?? null,
    ...(current.provider_code && { provider_code: current.provider_code }),
    ...(current.time && { last_update: current.time }),
    ...(current.local_time && { last_update_local: current.local_time }),
    events,
  };
}
