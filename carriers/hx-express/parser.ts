/**
 * HX Express's homepage, www.hx-ep.com. Its tracking form posts `action=massActivity`, `user_action=tracking` and the
 * number as `billcodelist` to the site's WordPress service, `/wp-admin/admin-ajax.php`, which answers `{status, data}`.
 * The page reads a status of 1 as a success and draws each entry of `data`: its number (`number`) and its rows (`list`:
 * `statusRemark`, `statusTime`), in the order given. Any other status comes with a message (`output`), which the page
 * shows; for a number HX Express does not hold it is `没有查询到该单号！` ("this number was not found").
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { explicitOffsetTime, EXPLICIT_OFFSET_PATTERN } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'HX Express';
export const HX_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
const MAX_ENTRIES = 20;
// The form takes a consolidation number (集运单号); taken here as one number of 5 to 40 letters, digits and hyphens
// with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-03-02 05:40:00", or with slashes or a T, without seconds or with a fraction.
const WALL_CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?$/;
// The service's message for a number it does not hold.
const NOT_FOUND = /^没有查询到该单号[!！]?$/u;
// No wording of HX Express's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string) => value.padStart(2, '0');
// The page draws a list or an object's values alike.
const listed = (value: unknown): unknown[] | null => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : null);

/** An HX Express number, upper case and without spaces. */
export function normalizeHxNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's clock: an instant when it states an offset, else its wall clock as the page shows it. Rows give no zone. */
function clockOf(value: unknown): { time: string; at: number } | { local_time: string; at: number } {
  const raw = text(value, 40);
  if (EXPLICIT_OFFSET_PATTERN.test(raw)) {
    const time = explicitOffsetTime(raw.replace(' ', 'T'));
    if (time) return { time: time.iso, at: time.timestamp };
  }
  const match = WALL_CLOCK.exec(raw);
  const local = match ? `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}T${pad(match[4]!)}:${match[5]}:${match[6] ?? '00'}` : '';
  const at = Date.parse(`${local}Z`);
  if (!match || Number.isNaN(at) || new Date(at).toISOString().slice(0, 19) !== local) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return { local_time: local, at };
}

/** The service's reply for one number: the parcel's rows newest first. */
export function parseHxReply(body: string, raw: string): CarrierResult {
  const number = normalizeHxNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('status' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (String(reply.status) !== '1') {
    if (NOT_FOUND.test(text(reply.output, 200))) throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  const entries = listed(reply.data);
  if (!entries || entries.length > MAX_ENTRIES || !entries.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list`);
  // The page heads each entry with its number: the entry that names the number asked, else the only entry when it names
  // none.
  const named = (entry: Record<string, unknown>) => squeeze(text(entry.number, 64));
  const parcel = entries.find((entry) => named(entry) === number) ?? (entries.length === 1 && !named(entries[0]!) ? entries[0] : undefined);
  if (!parcel) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without this number`);
  const rows = parcel.list === undefined || parcel.list === null ? [] : listed(parcel.list);
  if (!rows || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; at: number; index: number }[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = text(row.statusRemark, 500);
    if (!description) continue;
    const { at, ...clock } = clockOf(row.statusTime);
    const key = JSON.stringify([clock, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ at, index: kept.length, event: { ...clock, description,
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one minute keep the order the reply gives.
  kept.sort((a, b) => b.at - a.at || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}
