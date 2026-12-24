/**
 * Online Worldwide's tracker. The cargo tracking page at online56.com.cn asks `/k5_api.php?bill_no=<number>` on the
 * same site, which answers `code` 1 with the waybill it read (`waybill_no`, `track_no`), its destination country
 * (`country`), a status code (`status`: 1 in transit, 2 delivered, 3 exception) and `traces`, newest first, each a
 * wall-clock time, a place and a description: Online Worldwide's own scans in Guangzhou, then the delivering partner's.
 * It answers a number it has no record of the same way, with status 0 and no traces, so that reply shows no parcel
 * without saying the number is unknown.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { onlineWorldwideCodeLabel, onlineWorldwideCodeStage, onlineWorldwideScanStage, statusMap } from './status.js';

export const PROVIDER = 'online-worldwide-logistics';
export const ONLINE_WORLDWIDE_MAX_BYTES = 512 * 1024;
const MAX_TRACES = 300;
// Its own waybills are eleven digits; the page sends whatever is typed, trimmed.
const NUMBER = /^[A-Z0-9-]{6,30}$/;
// The record gives the Emirates by their initials, and may give Saudi Arabia, its first market, the same way.
const SHORT_NAMES: ReadonlyMap<string, string> = new Map([['UAE', 'AE'], ['KSA', 'SA']]);
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

/** A waybill number as the page sends it: trimmed, here also in upper case and without inner spaces. */
export function normalizeOnlineWorldwideNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.normalize('NFKC').toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Online Worldwide waybill numbers are 6 to 30 letters, digits and hyphens');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const comparable = (value: unknown) => (typeof value === 'string' ? value.normalize('NFKC').toUpperCase().replace(/\s+/gu, '') : '');

function wallClock(value: unknown): string {
  const parts = CLOCK.exec(text(value, 40));
  const date = parts ? calendarDay(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
  if (!parts || !date) return invalid('Online Worldwide returned an invalid time');
  return `${date}T${parts[4]}:${parts[5]}:${parts[6] ?? '00'}`;
}

/** The waybill's record, its scans newest first. */
export function parseOnlineWorldwideReply(body: string, raw: string): CarrierResult {
  const number = normalizeOnlineWorldwideNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch (error) {
    throw new SchemaError(PROVIDER, 'Online Worldwide returned a reply that is not JSON', { cause: error });
  }
  if (!isRecord(reply)) return invalid('Online Worldwide returned an invalid reply');
  // The page reads a record only with code 1; any other answer is a failed lookup, such as an empty number.
  if (reply.code !== 1) throw new IndeterminateError(PROVIDER, 'Online Worldwide could not look the number up');
  if (comparable(reply.waybill_no) !== number && comparable(reply.track_no) !== number) {
    throw new IndeterminateError(PROVIDER, 'Online Worldwide answered for another number');
  }
  if (!Array.isArray(reply.traces) || reply.traces.length > MAX_TRACES) return invalid('Online Worldwide returned an invalid list of scans');
  if (typeof reply.status !== 'number' || !Number.isSafeInteger(reply.status)) return invalid('Online Worldwide returned an invalid status');
  const code = String(reply.status);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const trace of reply.traces as unknown[]) {
    if (!isRecord(trace)) return invalid('Online Worldwide returned an invalid scan');
    const description = text(trace.desc, 300);
    if (!description) continue;
    const location = text(trace.location, 200);
    const event: CarrierEvent = { local_time: wallClock(trace.time), description, ...(location ? { location } : {}) };
    const stage = onlineWorldwideScanStage(description);
    if (stage) Object.assign(event, { stage, stage_source: 'carrier_map' });
    const id = JSON.stringify([event.local_time, description, location]);
    if (seen.has(id)) continue;
    seen.add(id);
    events.push(event);
  }
  // The record of a number the tracker does not hold: status 0, no scans.
  if (events.length === 0) {
    throw new NoHistoryError(PROVIDER, 'Online Worldwide has no record or scan under the number', { reason: 'no_history' });
  }
  // Newest first; the reply's order, newest first, breaks ties.
  const ordered = events.map((event, index) => ({ event, index }))
    .sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index).map(({ event }) => event);

  // The scans say more than the record's coarse code, which only stands in when no scan is staged.
  const stage = (leadingScan(ordered, statusMap)?.stage ?? onlineWorldwideCodeStage(code)) as Stage | undefined;
  const latest = ordered[0]!;
  const country = text(reply.country, 60);
  const iso = SHORT_NAMES.get(country.toUpperCase()) ?? countryCode(country);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' as const } : {}),
    provider_code: code,
    last_status_text: latest.description ?? onlineWorldwideCodeLabel(code) ?? code,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(iso ? { destination_country: iso } : country ? { destination_country_name: country } : {}),
    events: ordered,
  };
}
