import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { isXcargoReference } from '../../core/detection/xcargo.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { calendarDay, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { xcargoState } from './status.js';

export const PROVIDER = 'X-Cargo';
export const MAX_BYTES = 1024 * 1024;
const MISSING = 'No se encontró ningún elemento para ese identificador.';
// The reply states no offset. The platform's former reply gave the same digits with "GMT-06:00", Mexico City's clock, on every row.
const OFFSET = '-06:00';

export function normalizeXcargoNumber(raw: string): string {
  if (!isXcargoReference(raw)) throw new InvalidInputError(PROVIDER, 'X-Cargo requires a whole sixteen-digit reference');
  return normalizeTrackingNumber(raw);
}

export function xcargoUrl(raw: string): string {
  return 'https://api.bigsmart.mx/api/web-tracking/' + normalizeXcargoNumber(raw) + '?language=es';
}

export function assertXcargoGuestText(text: string): void {
  if (/<title>\s*(?:Just a moment|Access Denied|Attention Required|403 Forbidden)|_cf_chl_opt|verify (?:that )?you are human|incapsula incident id/i.test(text)) {
    throw new ChallengeError(PROVIDER, 'X-Cargo returned browser verification');
  }
}

function clock(value: unknown): string {
  const match = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2}) ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)$/.exec(value);
  const result = match && Number(match[1]) >= 2000 && calendarDay(Number(match[1]), Number(match[2]), Number(match[3]))
    ? explicitOffsetTime(`${match[1]}-${match[2]}-${match[3]}T${match[4]}${OFFSET}`) : null;
  if (!result) throw new SchemaError(PROVIDER, 'X-Cargo returned an invalid scan clock');
  return result.iso;
}

/** The recipient's town and state, which the platform names on the order. */
function recipientTown(order: JsonObject): string {
  return [order.customer_municipality, order.customer_state].map(value => typeof value === 'string' ? clean(value, 80) : '').filter(Boolean).join(', ');
}

/** Bind the group reference; never infer X-Cargo from the platform alone. */
export function parseXcargo(payload: unknown, raw: string, httpStatus = 200): CarrierResult {
  const number = normalizeXcargoNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'X-Cargo returned no tracking object');
  if (httpStatus === 404 && payload.message === MISSING && payload.error === MISSING && Object.keys(payload).length === 2) {
    throw new NotFoundError(PROVIDER);
  }
  if (httpStatus !== 200) throw new IndeterminateError(PROVIDER, 'X-Cargo did not complete its guest lookup');
  if (payload.tracking_number !== number || payload.reference_tracking_number !== number) {
    throw new SchemaError(PROVIDER, 'X-Cargo returned another tracking identity');
  }
  if (typeof payload.primary_client_name !== 'string' || payload.primary_client_name.trim().toLowerCase() !== 'fontylink') {
    throw new NoHistoryError(PROVIDER, 'The shared platform did not confirm an X-Cargo group shipment', { reason: 'unsupported_network' });
  }
  if (!Array.isArray(payload.data) || payload.data.length > 500) throw new SchemaError(PROVIDER, 'X-Cargo returned an invalid scan list');
  if (!payload.data.length) throw new NoHistoryError(PROVIDER, 'X-Cargo returned no dated history');
  const rows: { event: CarrierEvent; index: number; timestamp: number }[] = [];
  const seen = new Set<string>();
  for (const [index, row] of (payload.data as unknown[]).entries()) {
    if (!isRecord(row) || !isRecord(row.status_code)
      || !Number.isSafeInteger(row.status_code.code) || Number(row.status_code.code) < 0 || Number(row.status_code.code) > 99999) {
      throw new SchemaError(PROVIDER, 'X-Cargo returned an invalid scan or status');
    }
    const code = String(row.status_code.code), mapped = xcargoState(code), time = clock(row.created_at);
    // Stations, proof and GPS stay out. A code the map lacks keeps the platform's own words for it, one phrase per code.
    const activity = typeof row.status_code.activity === 'string' ? clean(row.status_code.activity, 120) : '';
    const event: CarrierEvent = { time, provider_code: code, description: mapped?.description ?? (activity || 'Tracking update'),
      ...(mapped ? { stage: mapped.stage, stage_source: 'carrier_map' } : {}) };
    const key = JSON.stringify(event);
    if (!seen.has(key)) { seen.add(key); rows.push({ event, index, timestamp: Date.parse(time) }); }
  }
  // The reply runs oldest first, so of the rows of one second the last is the newest.
  rows.sort((a, b) => b.timestamp - a.timestamp || b.index - a.index);
  const newest = rows[0]!.event, stage = xcargoState(newest.provider_code!)?.stage, town = recipientTown(payload);
  return { status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}), provider_code: newest.provider_code,
    last_status_text: newest.description, last_update: newest.time!, expected_delivery: null,
    ...(town ? { receiver_address: town } : {}),
    ...(rows.length > 100 ? { history_truncated: true } : {}), events: rows.slice(0, 100).map(row => row.event) };
}
