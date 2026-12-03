/**
 * PAGO Logistics' tracking form on szpago.com. The page posts `{number}` to the site's own `/api/tracking`, which
 * answers `{number, state, shipmentStatus, events}`, and draws the reply only when `number` is the number asked.
 * `state` `not_found` with no events says the firm holds no parcel under the number. Otherwise the page draws each
 * event's `time`, `location` and `description` as written, with `status` in place of an empty description, and
 * labels the parcel delivered when `shipmentStatus` is `delivered`.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'PAGO Logistics';
export const PAGO_MAX_BYTES = 512 * 1024;
// The page refuses a reply with more events.
const MAX_ROWS = 1000;
// The page takes a letter or digit followed by letters, digits and . _ / -; taken here as 5 to 40 of them with a digit.
const NUMBER = /^(?=[A-Z0-9._/-]*\d)[A-Z0-9][A-Z0-9._/-]{4,39}$/;
// "2026-11-30 14:05:00", or with slashes or a T; seconds optional; an offset when the row states one.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,3})?\s*(Z|[+-]\d{2}:?\d{2})?$/i;
// The parcel status the page labels delivered (已签收).
const DELIVERED = 'delivered';
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');

/** A PAGO number, upper case and without spaces. */
export function normalizePagoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and . _ / -`);
  return number;
}

/** A row's clock: an instant when the row states its offset, else its wall clock. The page converts neither. */
function rowClock(value: string): Pick<CarrierEvent, 'time' | 'local_time'> & { wall: string } {
  const match = CLOCK.exec(value);
  const invalid = () => new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event time`);
  if (!match) throw invalid();
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) throw invalid();
  const wall = `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${pad(match[6] ?? '00')}`;
  if (!match[7]) return { wall, local_time: wall };
  const offset = match[7].toUpperCase() === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  const instant = explicitOffsetTime(`${wall}${offset}`);
  if (!instant) throw invalid();
  return { wall, time: instant.iso };
}

/** The form's reply for one number: its events newest first, each on the clock it states. */
export function parsePagoReply(body: string, raw: string): CarrierResult {
  const number = normalizePagoNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || typeof reply.number !== 'string' || !['found', 'not_found'].includes(reply.state as string)
    || !Array.isArray(reply.events) || reply.events.length > MAX_ROWS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  if (squeeze(reply.number) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const rows: unknown[] = reply.events;
  if (!rows.length) {
    if (reply.state === 'not_found') throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  }

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; wall: string; index: number }[] = [];
  for (const row of rows) {
    // The page refuses an event without these four strings.
    if (!isRecord(row) || ['time', 'location', 'description', 'status'].some((key) => typeof row[key] !== 'string')) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event`);
    }
    const description = text(row.description, 500) || text(row.status, 500);
    const clock = text(row.time, 40);
    // The page shows an event without a time as undated; one without a clock cannot be placed among the others.
    if (!description || !clock) continue;
    const { wall, ...when } = rowClock(clock);
    const location = text(row.location, 120);
    const key = JSON.stringify([wall, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ wall, index: kept.length, event: { ...when, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first by the clocks the rows state; rows of one minute keep the order the reply lists them in.
  kept.sort((a, b) => b.wall.localeCompare(a.wall) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  // The page calls the parcel delivered on its status, whatever its rows say.
  const delivered = reply.shipmentStatus === DELIVERED;
  const stage = delivered ? 'delivered' : lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: delivered ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}
