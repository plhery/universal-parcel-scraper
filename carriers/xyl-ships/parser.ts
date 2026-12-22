import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { plannedEvent, plannedEvents } from '../../core/result/planned.js';
import { plannedDelivery } from '../../core/result/written.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean, unescapeHtmlQuotes } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { templateRow, xylShipsStage } from './status.js';

export const PROVIDER = 'XYL-Ships';
export const XYL_SHIPS_ENDPOINT = 'https://siking-track.com/api/tracking/';

export function normalizeXylShipsNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^[A-Z0-9]{6,40}$/.test(number)) throw new InvalidInputError(PROVIDER, 'XYL-Ships needs a whole tracking number');
  if (/^(?:NUDE|XLWL)(?!\d{10}(?!\d))/.test(number)) throw new InvalidInputError(PROVIDER, 'XYL-Ships waybills have ten digits after NUDE or XLWL');
  return number;
}

function field(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max) throw new SchemaError(PROVIDER, 'XYL-Ships returned an invalid tracking field');
  // The tracker escapes quotes and ampersands for HTML in its places and wordings (`&#039;` for an apostrophe).
  return clean(unescapeHtmlQuotes(value), max);
}

/**
 * The rows in the destination city are placed at the recipient's town as the order gives it. An order that gives the
 * whole street address there, as on its street line, would place a parcel still on its way at the recipient's door: such
 * a place keeps only its parts without a number, the town.
 */
function town(place: string, street: string): string {
  if (!street || place.toLocaleLowerCase('en-US') !== street.toLocaleLowerCase('en-US')) return place;
  return place.split(',').map(part => part.trim()).filter(part => part && !/\d/.test(part)).join(', ');
}

/**
 * The tracker's JSON: one transfer bound to the whole number, with scans stamped with their offset, and the rows its
 * route template wrote as `planned_events`.
 */
export function parseXylShips(payload: unknown, raw: string): CarrierResult {
  const number = normalizeXylShipsNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, 'XYL-Ships returned no tracking envelope');
  if (payload.code === -1 && isRecord(payload.message) && payload.message.error === '未找到对应的物流订单') throw new NotFoundError(PROVIDER);
  if (payload.code !== 0) throw new IndeterminateError(PROVIDER, 'XYL-Ships did not complete the lookup');
  const record = payload.data;
  if (!isRecord(record)) throw new SchemaError(PROVIDER, 'XYL-Ships returned no shipment');
  if (typeof record.transfer_no !== 'string' || normalizeTrackingNumber(record.transfer_no) !== number) {
    throw new SchemaError(PROVIDER, 'XYL-Ships returned another shipment');
  }
  if (!Array.isArray(record.events) || record.events.length > 500) throw new SchemaError(PROVIDER, 'XYL-Ships returned an invalid history');
  if (!record.events.length) throw new NoHistoryError(PROVIDER, 'XYL-Ships returned no scans');
  // Where the parcel is addressed: the recipient's street, then their town. The sender's address is not read.
  const addressed = (value: unknown) => value == null ? '' : field(value, 300);
  const street = addressed(record.receiving_address), city = addressed(record.receiving_city);
  const scans: { event: CarrierEvent; at: number }[] = [], seen = new Set<string>();
  for (const row of record.events as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'XYL-Ships returned an invalid scan');
    const at = explicitOffsetTime(row.event_time), description = field(row.content, 2000);
    if (!at) throw new SchemaError(PROVIDER, 'XYL-Ships returned an invalid scan clock');
    if (!description || /[<>]/.test(description)) throw new SchemaError(PROVIDER, 'XYL-Ships returned no scan wording');
    const location = row.location == null ? '' : town(field(row.location, 200), street), stage = xylShipsStage(null, description);
    const event: CarrierEvent = { time: at.iso, description, ...(location ? { location } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
    const key = JSON.stringify(event);
    if (!seen.has(key)) { seen.add(key); scans.push({ event, at: at.timestamp }); }
  }
  // The tracker lists the newest first; `order` names the order, not a position. The route template's rows, and a
  // delivery round or delivery in other words, are written from the order's plan, not scanned, and stay steps written
  // ahead whatever their clocks: the parcel's scans are the rows entered for it alone.
  const sorted = scans.sort((a, b) => b.at - a.at).map(scan => scan.event);
  const held = sorted.filter(event => templateRow(event.description!) || plannedDelivery(event));
  const events = sorted.filter(event => !held.includes(event));
  const ahead = held.length ? { written_ahead: [...new Set(held.map(event => event.time!))], planned_events: plannedEvents(held.map(plannedEvent)) } : null;
  const latest = events[0];
  if (!latest) {
    throw new NoHistoryError(PROVIDER, 'XYL-Ships lists only the rows its route template wrote', {
      reason: 'written_ahead', writtenAhead: ahead!.written_ahead, plannedEvents: ahead!.planned_events });
  }
  const stage = latest.stage as Stage | undefined;
  const address = [street, city !== street ? city : ''].filter(Boolean).join('\n');
  const country = typeof record.destination_country === 'string' && /^[A-Z]{2}$/.test(record.destination_country) ? record.destination_country : '';
  return { status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: latest.description!, last_update: latest.time!,
    ...(address ? { receiver_address: address } : {}), ...(country ? { destination_country: country } : {}),
    expected_delivery: null, events: events.slice(0, 100), ...(events.length > 100 ? { history_truncated: true } : {}),
    ...(ahead ?? {}) };
}
