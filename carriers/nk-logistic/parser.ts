/**
 * NK Logistic's tracker. The tracking page at tracking.nklogistic.pl posts the number as `parcelNumber`, in JSON,
 * to `api.nklogistic.pl/noweKoloryParcelApi/api/v1/getParcelHistory/`, which answers `success` and the parcel's
 * statuses (`statusHistoryList`), each with the number (`parcelNumber`), a status code (`code`), its wording
 * (`description`) and its date (`creationDate`). A number it does not hold gets `success` false and the error
 * ERROR_103, which the page words "Nie znaleziono paczki o numerze", "no parcel found under number".
 *
 * The page shows only the statuses whose code it lists, with their wording and date as they come: a date
 * without an offset is a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { isNkReturning, isShownNkCode, nkCodeStage, statusMap } from './status.js';

export const PROVIDER = 'NK Logistic';
export const NK_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
/** The API's error for a number it does not hold. */
export const NOT_FOUND_ERROR = 'ERROR_103';
// NK Logistic publishes no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-03-14T10:32:05.123", "2026-03-14 10:32" or an ISO time with an offset.
const ISO_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,9})?(Z|[+-]\d{2}:?\d{2})?$/;
// "14.03.2026 10:32:05", as a Polish page writes a date.
const DOTTED_CLOCK = /^(\d{2})\.(\d{2})\.(\d{4}),?\s+(\d{2}):(\d{2})(?::(\d{2}))?$/;

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An NK Logistic number, upper case and without spaces. */
export function normalizeNkNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** A status's date: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 946_684_800_000) return { time: new Date(value).toISOString() };
  const written = text(value, 40);
  const iso = ISO_CLOCK.exec(written);
  const dotted = iso ? null : DOTTED_CLOCK.exec(written);
  const parts = iso ? [iso[1], iso[2], iso[3], iso[4], iso[5], iso[6]] : dotted ? [dotted[3], dotted[2], dotted[1], dotted[4], dotted[5], dotted[6]] : null;
  if (!parts) return null;
  const [year, month, day, hour, minute] = parts.slice(0, 5).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || minute > 59) return null;
  const wall = `${parts[0]}-${parts[1]}-${parts[2]}T${parts[3]}:${parts[4]}:${parts[5] ?? '00'}`;
  const offset = iso?.[7];
  if (offset) return { time: new Date(`${wall}${offset === 'Z' ? 'Z' : offset.replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2')}`).toISOString() };
  return { local_time: wall };
}

/** The reply for one number: the statuses the page shows, newest first, staged by their codes. */
export function parseNkReply(body: string, raw: string): CarrierResult {
  const number = normalizeNkNumber(raw);
  // A web page in place of the service's JSON is a block or an error page, not an answer about the parcel.
  if (/^\s*</.test(body)) throw new TransportError(PROVIDER, `${PROVIDER} answered with a web page`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.success !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!reply.success) {
    if (isRecord(reply.error) && reply.error.code === NOT_FOUND_ERROR) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the number up`);
  }
  const list = reply.statusHistoryList ?? [];
  if (!Array.isArray(list) || list.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of statuses`);
  if (!list.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
  // Every status names its parcel: a status of another parcel is not this one's answer.
  if (list.some((status) => typeof status.parcelNumber === 'string' && squeeze(status.parcelNumber) !== number)) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }

  // The reply's order decides between statuses at the same time; it is read newest first.
  const clocks = list.map((status) => readClock(status.creationDate));
  const firstClock = clocks.find(Boolean);
  const lastClock = [...clocks].reverse().find(Boolean);
  const key = (clock: Pick<CarrierEvent, 'time' | 'local_time'>) => clock.time ?? clock.local_time!;
  const oldestFirst = firstClock && lastClock && key(firstClock) < key(lastClock);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const [index, status] of (oldestFirst ? [...list.entries()].reverse() : [...list.entries()])) {
    const code = text(status.code, 64);
    if (!isShownNkCode(code)) continue;
    const when = clocks[index];
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status date`);
    const description = text(status.description, 300);
    const id = JSON.stringify([when, code, description]);
    if (seen.has(id)) continue;
    seen.add(id);
    events.push({ ...when, ...(description ? { description } : {}), provider_code: code, stage: nkCodeStage(code)!, stage_source: 'carrier_map',
      ...(isNkReturning(code) ? { return_state: 'under_way' as const } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  events.sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: latest.description ?? null,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}
