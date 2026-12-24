/**
 * Makizto's tracking app reads its Supabase project's `shipments` row for the number typed in, then the row's
 * `status_history`, oldest first. The row carries the current status (Pending, In Transit, Delivered or Failed), the
 * pickup and expected delivery dates and the delivery date; each history row a status and the instant it was
 * written. The adapter asks for both in one PostgREST read, the row's history embedded, with the recipient, the
 * destination and the courier the page shows. A number the project holds no row for comes back as an empty list.
 */
import { InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { makiztoStage } from './status.js';

export const PROVIDER = 'Makizto';
export const MAKIZTO_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 200;
const STATUS = /^[A-Za-z][A-Za-z ]{1,30}$/;

/** Six digits, the only numbers the tracking form takes. */
export function normalizeMakiztoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 20 ? raw.replace(/\s+/g, '') : '';
  if (!/^\d{6}$/.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} tracking numbers are six digits`);
  return number;
}

function status(value: unknown): string {
  if (typeof value !== 'string' || !STATUS.test(value.trim())) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
  return value.trim().replace(/\s+/g, ' ');
}

/** A calendar date, `2026-04-14`, as the app keeps pickup and delivery dates. */
function day(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!match || !calendarDay(Number(match[1]), Number(match[2]), Number(match[3]))) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid date`);
  }
  return value as string;
}

/** A name or an address the staff typed. */
function typed(value: unknown, max: number): string {
  return typeof value === 'string' ? clean(value, max) : '';
}

function change(row: unknown): CarrierEvent {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status change`);
  const label = status(row.status);
  const written = explicitOffsetTime(row.created_at);
  if (!written) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
  const stage = makiztoStage(label);
  // The note beside a change is free text the staff write, and is left out.
  return { time: written.iso, description: label, provider_code: label, ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
}

/** The shipment the project holds for the number asked, its status changes newest first. */
export function parseMakiztoReply(body: unknown, raw: string): CarrierResult {
  const number = normalizeMakiztoNumber(raw);
  if (!Array.isArray(body)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!body.length) throw new NotFoundError(PROVIDER);
  if (body.length > 1) throw new SchemaError(PROVIDER, `${PROVIDER} returned more than one shipment for the number`);
  const row: unknown = body[0];
  if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  if (row.tracking_number !== number) throw new SchemaError(PROVIDER, `${PROVIDER} answered for another number`);
  const current = status(row.status);
  const history = row.status_history ?? [];
  if (!Array.isArray(history) || history.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid timeline`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const entry of history) {
    const event = change(entry);
    const key = `${event.time} ${event.provider_code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  const stage: Stage | undefined = makiztoStage(current);
  const expected = day(row.expected_delivery_date);
  const receiver = typed(row.recipient_name, 120);
  const address = typed(row.destination_address, 300);
  // Staff name the assigned courier; until the parcel moves, that can be who collects it.
  const courier = stage === 'registered' ? '' : typed(row.delivered_by, 120);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: current,
    last_status_text: current,
    last_update: events[0]?.time ?? null,
    expected_delivery: stage === 'delivered' ? null : expected,
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(courier ? { courier_name: courier } : {}),
    events,
  };
}
