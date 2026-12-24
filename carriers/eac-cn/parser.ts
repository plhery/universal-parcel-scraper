/**
 * EAC's tracker. The tracking page at szeac.com posts the numbers, one per line, as `number` to
 * `www.szeac.com/query.html` (with `at=query` and `search_type=search_track`), which answers `code` 1 and a
 * row per number it holds: the number (`tracking_number`), the origin and destination countries, the signing
 * time (`sign_time`) and the scans (`tracks`: `time`, `location`, `content`, `status`), newest first. A number it
 * does not hold gets no row, so an unknown one alone gets an empty list.
 *
 * The page shows a scan's time as it comes, so a time without an offset is a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { chineseCountryCode } from '../linhan/countries.js';

export const PROVIDER = 'EAC';
export const EAC_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
// The site gives no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

/** EAC's scans are free text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');

/** An EAC number, upper case and without spaces, as the tracking page sends it. */
export function normalizeEacNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** A time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/** The row for one number: its scans newest first, staged by their wording, and whether it is signed for. */
export function parseEacReply(body: string, raw: string): CarrierResult {
  const number = normalizeEacNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The page shows the service's message for any other code.
  if (reply.code !== 1 && reply.code !== '1') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(reply.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of parcels`);
  if (!reply.data.length) throw new NotFoundError(PROVIDER);
  const row = reply.data.find((candidate): candidate is Record<string, unknown> => isRecord(candidate)
    && typeof candidate.tracking_number === 'string' && candidate.tracking_number.trim().toUpperCase() === number);
  if (!row) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  const scans = row.tracks ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(scan.content, 300);
    if (!description) continue;
    const when = readClock(scan.time);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
    const location = text(scan.location, 160);
    const key = JSON.stringify([when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ ...when, description, ...(location ? { location } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, by instant or wall clock as each scan gives it; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  // The page marks a parcel with a signing time as signed for.
  const signedAt = row.sign_time === undefined || row.sign_time === null || row.sign_time === '' ? null : readClock(row.sign_time);
  if (signedAt === null && text(row.sign_time, 40)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid signing time`);
  // In Chinese, "美国".
  const country = text(row.to_country, 60);
  const iso = chineseCountryCode(country);
  const lead = leadingScan(events, statusMap);
  const stage: Stage | undefined = signedAt ? 'delivered' : lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: signedAt ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(signedAt?.time ? { delivered_at: signedAt.time } : {}),
    expected_delivery: null,
    ...(iso ? { destination_country: iso } : country ? { destination_country_name: country } : {}),
    events,
  };
}
