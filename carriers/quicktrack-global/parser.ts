/**
 * QuickTrack Global's tracking page on quicktrackglobal.com. The page asks
 * `app.dropshipchinapro.com/api/quickTrack/query?trackNo=<number>`, which answers `{code, data, msg, success}`. The
 * page draws the first entry of `data`: its rows (`trackDetails`: `trackDate`, `trackContent`, `trackLocation`) and its
 * status (`trackStatus`), which says delivered when it is 2. A number the firm does not hold leaves `data` empty. The
 * day counts are not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'QuickTrack Global';
export const QUICKTRACK_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The page takes numbers separated by commas or spaces; taken here as one number of 5 to 40 letters, digits and
// hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-11-30 14:05:00", or with slashes or a T; seconds optional.
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,3})?$/;
// The status the page reads as delivered.
const DELIVERED = 2;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');

/** A QuickTrack number, upper case and without spaces. */
export function normalizeQuickTrackNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock. The page writes no zone, and rows are written in several countries. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${pad(match[6] ?? '00')}`;
}

/** The page's reply for one number: the entry's rows newest first, on their wall clocks. */
export function parseQuickTrackReply(body: string, raw: string): CarrierResult {
  const number = normalizeQuickTrackNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('code' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.code !== 200 || reply.success !== true) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (!Array.isArray(reply.data) || reply.data.length > 20) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!reply.data.length) throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  const entry: unknown = reply.data[0];
  if (!isRecord(entry)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid entry`);
  // The page shows no number; an entry that names one must name the number asked.
  const named = ['trackNo', 'trackingNo', 'trackNumber'].map((key) => squeeze(text(entry[key], 64))).filter(Boolean);
  if (named.length && !named.includes(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const rows = entry.trackDetails ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.trackContent, 500);
    if (!description) continue;
    const local = wallClock(row.trackDate);
    const location = text(row.trackLocation, 120);
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ index: kept.length, event: { local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one minute keep the order the page lists them in.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  // The page says the parcel was delivered when the entry's status is 2, whatever its rows say.
  const delivered = entry.trackStatus === DELIVERED;
  const stage = delivered ? 'delivered' : lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: delivered ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
