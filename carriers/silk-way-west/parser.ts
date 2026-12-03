import { IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { textFromHtml } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { cargoImpStage } from './status.js';

export const provider = 'silk-way-west';
export const prefix = '501';

function readJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (cause) {
    throw new SchemaError(provider, 'Silk Way West returned unreadable tracking JSON', { cause });
  }
}

const field = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');

/**
 * Checks ENXT's `GET /api/TrackAndTrace/501-<serial>` reply. ENXT answers an unknown waybill with an ASP.NET
 * `application/problem+json` 404, which its tracker shows as "This AWB does not exist".
 */
export function checkWaybill(body: string, serial: string, httpStatus: number): void {
  const data = readJson(body);
  if (httpStatus === 404) {
    if (isRecord(data) && data.status === 404 && data.title === 'Not Found') {
      throw new NotFoundError(provider, 'Silk Way West has no record of this air waybill');
    }
    throw new SchemaError(provider, 'Silk Way West answered 404 without its not-found reply');
  }
  if (!isRecord(data) || !Array.isArray(data.routes)) throw new SchemaError(provider, 'Silk Way West omitted the waybill routing');
  if (field(data.prefix) !== prefix || field(data.serial) !== serial) {
    throw new IndeterminateError(provider, 'Silk Way West did not confirm the requested air waybill');
  }
}

function readUpdate(row: unknown): CarrierEvent | undefined {
  if (!isRecord(row)) return undefined;
  const code = field(row.FSU_Code).toUpperCase();
  const description = textFromHtml(row.FSU_Description) || code;
  if (!description) return undefined;
  const stage = code ? cargoImpStage(code) : undefined;
  const location = field(row.Origin_IATA);
  // ENXT writes the station's wall clock without an offset.
  const wall = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(field(row.Flight_Date));
  return {
    description,
    ...(code && { provider_code: code }),
    ...(stage && { stage, stage_source: 'carrier_map' }),
    ...(/^[A-Z]{3}$/.test(location) && { location }),
    ...(wall && { local_time: `${wall[1]}T${wall[2]}` }),
  };
}

/** Reads ENXT's `GET /api/Messages/GetFSUData` status updates for a waybill `checkWaybill` confirmed. */
export function parseUpdates(body: string): CarrierResult {
  const data = body.trim() ? readJson(body) : [];
  if (!Array.isArray(data)) throw new SchemaError(provider, 'Silk Way West returned unexpected status updates');
  const events = data.map(readUpdate).filter((event): event is CarrierEvent => event !== undefined)
    .sort((a, b) => (b.local_time ?? '').localeCompare(a.local_time ?? ''));
  const current = events[0];
  if (!current) throw new IndeterminateError(provider, 'Silk Way West listed the air waybill without status updates', { reason: 'listed' });
  const stage = current.provider_code ? cargoImpStage(current.provider_code) : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && { current_stage: stage, current_stage_source: 'carrier_map' }),
    last_status_text: current.description ?? null,
    ...(current.provider_code && { provider_code: current.provider_code }),
    ...(current.local_time && { last_update_local: current.local_time }),
    events,
  };
}
