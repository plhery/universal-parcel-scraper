/**
 * ESPOIRER's tracker. The tracking page at console.espoirer.com posts `{ hawbNoList: [numbers] }` to
 * `www.console.espoirer.com/prod/other/status` and reads `result`, a record per number it holds, in the
 * order asked: a number it does not hold has none. A record gives the times of its customs steps, and of an
 * export line's steps when `inOutType` is "1", then `orderTrackVoList`, the delivery company's rows oldest
 * first, each a status code (`orderTrackType`) and a time (`createTime`). The page shows each code by its
 * label, leaves out code 5, and never shows a row's place. Once another company delivers the parcel, the page names it
 * (`shippingClub`) with its number (`trackingNo`). The phones, signer and reason of the rows and the recipient's
 * address in the record are not on the page and are never read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { espoirerLabel, espoirerStage, statusMap } from './status.js';

export const PROVIDER = 'espoirer';
export const ESPOIRER_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// Guides show E and eleven digits; the page takes any number, without hyphens, underscores or dashes.
const NUMBER = /^[A-Z0-9]{6,30}$/;
// "2026-03-10 08:05:31" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// The record's dated steps, by the page's code for each: an export line's, else the customs steps of an import.
const EXPORT_STEPS = [['shipmentRegistered', '921'], ['shipmentReceived', '922'], ['decl', '923'], ['iid', '924'],
  ['estimatedDepartureTime', '925'], ['estimatedArrivalTime', '926'], ['customsDeclaredTime', '927'],
  ['customsClearanceCompletionTime', '928'], ['customsClearanceExceptionTime', '929']] as const;
const IMPORT_STEPS = [['decl', '901'], ['iid', '902']] as const;
// The delivery companies the page's script knows beside ESPOIRER's own service, by the names the record gives them.
const PARTNERS: Readonly<Record<string, string>> = {
  佐川急便: 'sagawa', 佐川: 'sagawa', '代引き（佐川）': 'sagawa',
  ネコポス: 'yamato', クロネコヤマト: 'yamato', ヤマトダメージ: 'yamato', YGX: 'yamato',
  'JP Post': 'japan-post', JPPost: 'japan-post', 日本郵政: 'japan-post', USPS: 'usps',
};
// The code the page leaves out of a record's rows.
const HIDDEN = 5;

/** An ESPOIRER number as the page sends it: upper case, without spaces, hyphens, underscores or dashes. */
export function normalizeEspoirerNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.normalize('NFKC').toUpperCase().replace(/[\s\-_—]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'ESPOIRER numbers are 6 to 30 letters and digits');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A time as the page's `new Date()` reads it: an instant for milliseconds or a stated offset, else a wall clock. */
function clockOf(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > Date.UTC(2001, 0, 1)) return { time: new Date(value).toISOString() };
  const parts = CLOCK.exec(text(value, 40));
  const date = parts ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
  if (!parts || !date) return invalid('ESPOIRER returned an invalid time');
  const wall = `${date}T${parts[4]}:${parts[5]}:${parts[6] ?? '00'}`;
  if (!parts[7]) return { local_time: wall };
  const offset = parts[7] === 'Z' ? 'Z' : parts[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

const present = (value: unknown) => value !== undefined && value !== null && value !== '';
const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;

function eventOf(code: string, when: Pick<CarrierEvent, 'time' | 'local_time'>): CarrierEvent {
  const stage = espoirerStage(code);
  return { ...when, description: espoirerLabel(code) ?? code, provider_code: code, ...(stage ? { stage, stage_source: 'carrier_map' as const } : {}) };
}

/** The record for one number, its steps and rows newest first. Steps dated after `readAt`, as estimates, are left out. */
export function parseEspoirerReply(body: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeEspoirerNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch (error) {
    throw new SchemaError(PROVIDER, 'ESPOIRER returned a reply that is not JSON', { cause: error });
  }
  if (!isRecord(reply)) return invalid('ESPOIRER returned an invalid reply');
  if (reply.errcode !== 0) throw new IndeterminateError(PROVIDER, 'ESPOIRER could not look the number up');
  if (!Array.isArray(reply.result) || reply.result.length > 1) return invalid('ESPOIRER returned an invalid list of records');
  // A number the service does not hold gets no record.
  if (reply.result.length === 0) throw new NotFoundError(PROVIDER);
  const record: unknown = (reply.result as unknown[])[0];
  if (!isRecord(record)) return invalid('ESPOIRER returned an invalid record');
  const own = (key: string) => normalizeEspoirerNumberOrEmpty(record[key]);
  if (own('hawbNo') !== number && own('trackingNo') !== number) throw new IndeterminateError(PROVIDER, 'ESPOIRER answered for another number');

  const events: CarrierEvent[] = [];
  const steps = record.inOutType === '1' ? EXPORT_STEPS : IMPORT_STEPS;
  for (const [key, code] of steps) if (present(record[key])) events.push(eventOf(code, clockOf(record[key])));
  const rows = record.orderTrackVoList ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) return invalid('ESPOIRER returned an invalid list of rows');
  for (const row of rows) {
    if (!isRecord(row)) return invalid('ESPOIRER returned an invalid row');
    const type = row.orderTrackType;
    if (type === undefined || type === null || type === HIDDEN) continue;
    if (typeof type !== 'number' || !Number.isSafeInteger(type) || type < 0) return invalid('ESPOIRER returned an invalid status code');
    events.push(eventOf(String(type), clockOf(row.createTime)));
  }
  const seen = new Set<string>();
  const shown = events.filter((event) => {
    const key = JSON.stringify([sortKey(event), event.provider_code]);
    // A wall clock is due once it has passed somewhere: no zone is more than 14 hours ahead of UTC.
    const due = event.time ? Date.parse(event.time) <= readAt : Date.parse(`${event.local_time}Z`) <= readAt + 14 * 3_600_000;
    return due && !seen.has(key) && Boolean(seen.add(key));
  });
  if (shown.length === 0) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the reply's order, oldest first, breaks ties.
  const ordered = shown.map((event, index) => ({ event, index }))
    .sort((a, b) => (sortKey(a.event) < sortKey(b.event) ? 1 : sortKey(a.event) > sortKey(b.event) ? -1 : b.index - a.index))
    .map(({ event }) => event);
  const latest = ordered[0]!;
  const lead = leadingScan(ordered, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const club = typeof record.shippingClub === 'string' ? record.shippingClub.trim() : '';
  const partner = Object.hasOwn(PARTNERS, club) ? PARTNERS[club] : undefined;
  const theirs = own('trackingNo');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: latest.provider_code!,
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    // ESPOIRER's own number stands in `trackingNo` until the handover.
    ...(partner && theirs !== number && NUMBER.test(theirs) ? { delivery_carrier: partner, delivery_tracking_number: theirs } : {}),
    events: ordered,
  };
}

/** A number of the record, as the page compares it; anything but a string is none. */
function normalizeEspoirerNumberOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFKC').toUpperCase().replace(/[\s\-_—]+/gu, '') : '';
}
