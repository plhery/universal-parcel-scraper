/**
 * LogixTrack's tracking page on logixtrack123.com. Its script asks `/tracking?info=<number>`, which answers
 * `{code, info, data}`: code 1 with the parcel in `data` (`number`, the sender's `oriNumber`, the service `oriChannel`,
 * `oriCountry` and `destCountry` in Chinese, and its rows in `events`: `time`, `content`, and sometimes `location` and a
 * `status` code), or code 0 with "No logistics information found for <number>" and empty `data`. Rows come newest
 * first, as text sorts their times, and the page lists them oldest first. A row's time is labelled UTC, or is the
 * wall clock of the service's own rows, which are placed in China. The service turned every labelled row to UTC from
 * China's clock, those written abroad too: such a row's wall clock is read back on China's, then on the destination's.
 * The service, the sender's countries and the places the rows abbreviate are not read, except China and the destination.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryTimeZone, explicitOffsetTime, EXPLICIT_OFFSET_PATTERN, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { chineseCountryCode } from '../linhan/countries.js';
import { logixtrackStage, statusMap } from './status.js';

export const PROVIDER = 'LogixTrack';
export const LOGIXTRACK_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page sends what is typed, trimmed; taken here as one number of 6 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// "2026-03-02 05:40:00", the wall clock of the service's own rows.
const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
const CODE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
// The answer for a number the service does not hold.
const NOT_FOUND = /^No logistics information found\b/i;
// China's clock: it sorts the service's own rows among the instants, as a consumer dates them by their place, and gives
// back the wall clock of a row written abroad.
const CHINA_OFFSET_MS = 8 * 3_600_000;
// The first row written abroad, and DHL's own, which can come while the parcel is still in China: "The shipment is in
// transit to DHL", "The instruction data for this shipment have been provided by the sender to DHL electronically".
const LANDED = /^flight arrived\b/i;
const DHL_ROW = /^the (?:shipment|instruction data)\b/i;

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A LogixTrack number, upper case and without spaces. */
export function normalizeLogixtrackNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters, digits and hyphens`);
  return number;
}

type Clock = Pick<CarrierEvent, 'time' | 'local_time' | 'time_zone' | 'time_zone_basis'> & { readonly at: number };

/** A row's clock: its instant, or its wall clock with the moment it sorts at. */
function clockOf(raw: string, china: boolean): Clock {
  if (EXPLICIT_OFFSET_PATTERN.test(raw)) {
    const time = explicitOffsetTime(raw);
    if (time) return { time: time.iso, at: time.timestamp };
  }
  const match = WALL_CLOCK.exec(raw);
  const local = match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}` : '';
  const at = Date.parse(`${local}Z`);
  if (!match || Number.isNaN(at) || new Date(at).toISOString().slice(0, 19) !== local) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return { local_time: local, at: china ? at - CHINA_OFFSET_MS : at };
}

/** The clock of a row written abroad, from the instant the service made of its wall clock by China's. */
function abroad({ at }: Clock, zone: string | null): Clock {
  const wall = new Date(at + CHINA_OFFSET_MS).toISOString().slice(0, 19);
  const read = zone ? isoTime(wall, zone) : null;
  return read ? { time: read.iso, local_time: wall, time_zone: zone!, time_zone_basis: 'destination', at: read.timestamp } : { local_time: wall, at };
}

/**
 * A row's place. The service's own rows name China as CN; other rows name a site by two letters, such as SZ for
 * Shenzhen, which reads as another country's code, so they are left without one. A longer place is kept as it comes.
 */
function placeOf(location: string): string {
  if (location === 'CN') return 'China';
  return /^[A-Z]{2,3}$/.test(location) ? '' : location;
}

/** The service's reply for one number. */
export function parseLogixtrackReply(body: string, raw: string): CarrierResult {
  const number = normalizeLogixtrackNumber(raw);
  // The lookup answers nothing at all to a request without the page's referrer.
  if (!body.trim()) throw new IndeterminateError(PROVIDER, `${PROVIDER} returned an empty answer`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('code' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (String(reply.code) !== '1') {
    const info = text(reply.info, 200);
    if (String(reply.code) === '0' && NOT_FOUND.test(info) && squeeze(info).endsWith(number)
      && (!isRecord(reply.data) || !Object.keys(reply.data).length)) {
      throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
    }
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  const parcel = reply.data;
  if (!isRecord(parcel)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel`);
  // The parcel is the one asked when it is under that number, or under that number of the sender's.
  if (![parcel.number, parcel.oriNumber].some((name) => squeeze(text(name, 64)) === number)) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  const rows = parcel.events ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const destination = chineseCountryCode(text(parcel.destCountry, 40));
  const zone = countryTimeZone(destination);
  const read = (rows as unknown[]).flatMap((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.content, 500);
    if (!description) return [];
    const location = placeOf(text(row.location, 120));
    const code = text(row.status, 64);
    if (code && !CODE.test(code)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row status`);
    return [{ description, location, code, clock: clockOf(text(row.time, 40), location === 'China') }];
  });
  const landing = Math.min(...read.filter(({ description, clock }) => clock.time && LANDED.test(description)).map(({ clock }) => clock.at));

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; at: number; index: number }[] = [];
  for (const { description, location, code, clock: given } of read) {
    const { at, ...clock } = given.time && (given.at >= landing || DHL_ROW.test(description)) ? abroad(given, zone) : given;
    const key = JSON.stringify([clock, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = logixtrackStage(description);
    kept.push({ at, index: kept.length, event: { ...clock, description, ...(location ? { location } : {}),
      ...(code ? { provider_code: code } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one moment keep the reply's order.
  kept.sort((a, b) => b.at - a.at || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time && !latest.time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    events,
  };
}
