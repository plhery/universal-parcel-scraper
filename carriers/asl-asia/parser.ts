/**
 * ASL's Track & Trace page, asl-global.net/track-trace. The page posts `{trackings: [numbers]}` to
 * `/api/v1/tracking/track-routings` on its own site, which answers `{status, success, data, count}`. `data` has an
 * entry for each number asked: the number (`tracking`), its status (`status`: `not-found`, `received`, `in-transit`,
 * `delivered` or `exception`, which the page names Not Found, Info Received, In Transit, Delivered and Exception) and
 * its rows, newest first (`routings`: `event`, `location`, `created_at`). The page draws a row's time in UTC. A number
 * ASL does not hold has the status `not-found` and no rows. The counts per status are not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'ASL';
export const ASL_MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
const MAX_ENTRIES = 20;
// The page keeps letters, digits and hyphens and asks numbers of five characters or more; taken here as one number of
// 5 to 40 with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// The status of a number ASL does not hold.
const NOT_FOUND = 'not-found';

/** The page's statuses, with the stage each gives (statuses.json). */
export const ASL_STATUSES: ReadonlyMap<string, Stage> = new Map(Object.entries({
  received: 'registered',
  'in-transit': 'in_transit',
  delivered: 'delivered',
  exception: 'exception',
} satisfies Record<string, Stage>));
// Rows carry no code: they take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };
// Row stages more precise than the Exception status.
const PRECISE_EXCEPTIONS: ReadonlySet<string> = new Set(['failed_attempt', 'returned', 'customs']);

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** An ASL number, upper case and without spaces. */
export function normalizeAslNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** The service's reply for one number: the parcel's rows newest first, as instants. */
export function parseAslReply(body: string, raw: string): CarrierResult {
  const number = normalizeAslNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('status' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.status !== 200 || reply.success !== true) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (!Array.isArray(reply.data) || reply.data.length > MAX_ENTRIES || !reply.data.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list`);
  }
  // Each entry names its number; the page lists the one asked.
  const entry = (reply.data as Record<string, unknown>[]).find((item) => squeeze(text(item.tracking, 64)) === number);
  if (!entry) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without this number`);
  const status = text(entry.status, 40).toLowerCase();
  if (status === NOT_FOUND) throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  const rows = entry.routings ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; at: number; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.event, 500);
    if (!description) continue;
    // The page reads the time as an instant and draws it in UTC.
    const time = explicitOffsetTime(row.created_at, 40);
    if (!time) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const location = text(row.location, 160);
    const key = JSON.stringify([time.timestamp, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ at: time.timestamp, index: kept.length, event: { time: time.iso, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one instant keep the order the reply gives.
  kept.sort((a, b) => b.at - a.at || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  // Delivered and Exception settle the parcel, unless a row names a failed attempt, a return or customs. Info Received
  // and In Transit stand only when no row gives a stage.
  const coded = ASL_STATUSES.get(status);
  const settled = coded === 'delivered' || (coded === 'exception' && !PRECISE_EXCEPTIONS.has(lead?.stage ?? ''));
  const stage = settled ? coded : (lead?.stage as Stage | undefined) ?? coded;
  const source = settled || !lead?.stage ? 'carrier_map' : lead.stage_source ?? 'carrier_map';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    events,
  };
}
