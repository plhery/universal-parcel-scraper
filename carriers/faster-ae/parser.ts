/**
 * Faster Express's tracking page at faster.ae/track. The page asks `faster.ae/api/portal/track?trackingNumber=<number>`,
 * which answers `{code, msg, data}`: with code 200, `data` lists an entry for each number it holds, and the page draws
 * its number (`trackingNumber`), its status (`statusDescEn`, else `currentStatus`), its route (`origin`, `destination`,
 * `serviceName`) and its rows, newest first (`nodes`: `nodeTime`, `descriptionEn`, `descriptionZh`). The rows also carry
 * their place (`locationEn`, `locationZh`), which the page does not draw. A number the service does not hold is answered
 * with code 404 and a message that no track was found for it. The route, the order number and the rows' operators are not
 * read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Faster Express';
export const FASTER_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
const MAX_ENTRIES = 20;
// The page's samples are FST and eleven digits, and the service splits a list of numbers; taken here as one number of
// 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-10-06T09:30:00", or with a space, without seconds or with a fraction.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?$/;
// The service's answer for a number it holds no track for: "no track was found for this number".
const NO_TRACK = /未查询到|\bnot found\b|\bno (?:track|record|result)/i;
// No code of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A Faster Express number, upper case and without spaces. */
export function normalizeFasterNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock. The service writes no zone, and rows are written in China and in the Gulf. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  const local = match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}` : '';
  const at = Date.parse(`${local}Z`);
  if (!match || Number.isNaN(at) || new Date(at).toISOString().slice(0, 19) !== local) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return local;
}

/** The service's answer for one number: its entry's rows newest first, on their wall clocks. */
export function parseFasterReply(body: string, raw: string): CarrierResult {
  const number = normalizeFasterNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || typeof reply.code !== 'number') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.code === 404 && NO_TRACK.test(text(reply.msg, 300))) {
    throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  }
  if (reply.code !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  // The page takes a single entry as the service may send it, outside a list.
  const entries: unknown = isRecord(reply.data) && 'nodes' in reply.data ? [reply.data] : reply.data;
  if (!Array.isArray(entries) || entries.length > MAX_ENTRIES || entries.some((entry) => !isRecord(entry))) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  // The service lists each number it holds under that number.
  const entry = (entries as Record<string, unknown>[]).find((candidate) => squeeze(text(candidate.trackingNumber, 64)) === number);
  if (!entry) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const rows = entry.nodes ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    // The page shows the English text when it is in English, else the Chinese.
    const description = text(row.descriptionEn, 500) || text(row.descriptionZh, 500);
    if (!description) continue;
    const local = wallClock(row.nodeTime);
    const location = text(row.locationEn, 120) || text(row.locationZh, 120);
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
  const stage = lead?.stage as Stage | undefined;
  // The page heads the entry with its status, which restates the newest row.
  const status = text(entry.statusDescEn, 500) || text(entry.currentStatus, 500);
  const service = text(entry.serviceName, 120);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: status || latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    events,
  };
}
