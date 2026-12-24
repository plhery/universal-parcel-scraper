import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { ponyExpressStage } from './status.js';

export const PROVIDER = 'pony-express';
// A waybill's reply is a few kilobytes; a long trip has a few dozen scans.
export const PONY_EXPRESS_MAX_BYTES = 256 * 1024;
const MAX_SCANS = 300;

// "08.02.2018" and "13:20": the scan's wall clock at the terminal, without a zone.
const DAY = /^(\d{2})\.(\d{2})\.(\d{4})$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
// The terminal the tracker appends to a scan's wording: "Отправление в пути. (Санкт-Петербург)".
const PLACE = /\s*\(([^()]{1,80})\)\s*$/;
const AT_OUTLET = /^Получено в\s/iu;
// The tracker's customer service, which it names as the place of notices sent from no terminal.
const NO_PLACE = new Set(['клиентская служба']);

/**
 * The forms the tracker asks for a number in, as printed on the waybill: ten digits as two, four
 * and four, or nine digits and a check digit; a dated e-commerce number with a hyphen after its
 * date; other references in letters and digits as they are. Ten digits without hyphens could be
 * either layout, so both are asked.
 */
export function ponyExpressQueries(raw: string): string[] {
  const value = typeof raw === 'string' && raw.length <= 64 ? raw.trim().toUpperCase() : '';
  if (/^\d{2}-\d{4}-\d{4}$/.test(value) || /^\d{9}-\d$/.test(value) || /^RU\d{6}-\d{6}$/.test(value)) return [value];
  const compact = value.replace(/[\s-]/g, '');
  if (/^\d{10}$/.test(compact)) return [`${compact.slice(0, 2)}-${compact.slice(2, 6)}-${compact.slice(6)}`, `${compact.slice(0, 9)}-${compact[9]}`];
  if (/^RU\d{12}$/.test(compact)) return [`${compact.slice(0, 8)}-${compact.slice(8)}`];
  if (/^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/.test(compact) && /^[A-Z0-9\s-]+$/.test(value)) return [compact];
  throw new InvalidInputError(PROVIDER, 'Enter the Pony Express waybill number as printed, such as 12-3456-7890');
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

function localTime(day: unknown, time: unknown): string | undefined {
  const date = typeof day === 'string' ? DAY.exec(day.trim()) : null;
  const clock = typeof time === 'string' ? TIME.exec(time.trim()) : null;
  const calendar = date && Number(date[3]) > 2000 ? calendarDay(Number(date[3]), Number(date[2]), Number(date[1])) : null;
  if (!calendar) return undefined;
  return clock ? `${calendar}T${clock[1]}:${clock[2]}:00` : undefined;
}

/** The scans the tracker lists for one number, oldest first, keyed `tariff`, `1:tariff`, `2:tariff` and so on. */
function rowsOf(value: unknown): Record<string, unknown>[] {
  if (!isRecord(value)) return invalid('Pony Express returned an unreadable shipment');
  const rows = Object.entries(value).map(([key, row]) => {
    const order = /^(?:(\d{1,4}):)?[a-z_]{1,30}$/.exec(key);
    if (!order || !isRecord(row)) return invalid('Pony Express returned an unreadable scan');
    return { order: Number(order[1] ?? 0), row };
  });
  if (rows.length > MAX_SCANS) return invalid('Pony Express returned too many scans');
  return rows.sort((a, b) => a.order - b.order).map(({ row }) => row);
}

/**
 * Reads the tracker's reply for the forms asked. `result` maps each to `false` when the tracker
 * holds nothing under it, or to its scans. Who signed is on the delivery's row and the destination
 * city on the waybill's own rows; the sender's city stays behind. Scans keep their terminal's wall clock.
 */
export function parsePonyExpress(payload: unknown, asked: readonly string[]): CarrierResult {
  if (isRecord(payload) && (payload.use_captcha === true || payload.error_type === 'captcha')) {
    throw new ChallengeError(PROVIDER, 'Pony Express asked for a CAPTCHA');
  }
  if (!isRecord(payload) || !isRecord(payload.result)) return invalid('Pony Express returned an unreadable reply');
  const result = payload.result;
  // The reply repeats each form asked as its key; a reply without them is for another request.
  if (!asked.every((form) => Object.hasOwn(result, form))) throw new IndeterminateError(PROVIDER, 'Pony Express answered for another number');
  const found = asked.filter((form) => result[form] !== false);
  if (found.length === 0) throw new NotFoundError(PROVIDER, 'Pony Express has no shipment under this number');
  if (found.length > 1) throw new IndeterminateError(PROVIDER, 'Pony Express holds shipments under both forms of this number');

  const rows = rowsOf(result[found[0]!]);
  let planned: string | undefined;
  let taken = '';
  let destination = '';
  const seen = new Set<string>();
  const scans: { index: number; event: CarrierEvent & { local_time: string; description: string } }[] = [];
  for (const [index, row] of rows.entries()) {
    const original = textFromHtml(typeof row.EventType === 'string' ? row.EventType : '', 500);
    if (typeof row.EventType !== 'string' && row.EventType !== null) invalid('Pony Express returned an invalid scan');
    const end = typeof row.EndDelivery === 'string' ? DAY.exec(row.EndDelivery.trim()) : null;
    if (end) planned = calendarDay(Number(end[3]), Number(end[2]), Number(end[1])) ?? planned;
    destination ||= clean(row.To, 120);
    // The page shows a row without a date as an awaited scan, not one that happened.
    if (row.EventDT == null || row.EventDT === '') continue;
    const local = localTime(row.EventDT, row.EventTM) ?? invalid('Pony Express returned an invalid scan time');
    if (!original) invalid('Pony Express returned a scan without its wording');
    const bracket = PLACE.exec(original);
    const place = bracket?.[1]?.trim();
    const description = bracket ? original.slice(0, bracket.index).trim() : original;
    const key = JSON.stringify([local, original]);
    if (seen.has(key)) continue;
    seen.add(key);
    const stage = ponyExpressStage(description);
    // The English reply labels the same name "Signature: …"; "Получено в …" is the outlet that took the parcel instead.
    if (stage === 'delivered') taken = clean(row.Consignee, 120) || taken;
    scans.push({ index, event: {
      local_time: local, description,
      ...(place ? { original_description: original } : {}),
      ...(place && !NO_PLACE.has(place.toLocaleLowerCase('ru-RU')) ? { location: place } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
    } });
  }
  if (scans.length === 0) throw new NoHistoryError(PROVIDER, 'Pony Express lists the shipment without scans', { reason: 'listed' });
  // The tracker lists scans in the order its terminals wrote them. Their clocks are each terminal's
  // own, across several zones, so that order, not the clocks, says which came last.
  const kept = scans.sort((a, b) => b.index - a.index).map(({ event }) => event);
  const stage = kept.find((event) => event.stage)?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: kept[0]!.description,
    last_update: null,
    last_update_local: kept[0]!.local_time,
    // The planned delivery day stays on the rows after the delivery, when it no longer says anything.
    expected_delivery: planned && stage !== 'delivered' ? planned : null,
    ...(destination ? { receiver_address: destination } : {}),
    ...(taken && stage === 'delivered' ? AT_OUTLET.test(taken) ? { delivery_note: taken } : { signed_by: taken } : {}),
    events: kept,
  };
}
