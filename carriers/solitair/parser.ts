/**
 * SolitAir's flight tracker on flighttracker.solitairholding.com, a page of Awery's cargo platform. Its search posts
 * `{"code": "<prefix>-<serial>"}` to `/api/`, which answers `{error, message, data_list}`. The page draws each entry of
 * `data_list`: the waybill (`awb_no`), its current status (`status`), whether the delivery is confirmed
 * (`delivery_confirmed`, which it labels "Delivered") and, under "Show details", its rows (`messages`: `action_date`,
 * `action_date_local`, `status`, `airport`, `message`). An unknown waybill is a 400 whose message says there are no
 * tracking results. Flights, pieces and weights are not read.
 */
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { isoTime, mislabeledWallTime } from '../../core/time/index.js';
import { clean, escapeRegExp } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'SolitAir';
export const SOLITAIR_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
const MAX_ENTRIES = 20;
// The answer the page shows for a waybill the tracker does not hold.
const NO_RESULTS = /^No Tracking Results for this AWB No\.?$/i;
// "2026-03-02 05:40:00", or with a T, seconds, fraction or offset.
const CLOCK = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?$/i;
// No wording of SolitAir's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');
const digitsOf = (value: string) => value.replace(/\D/g, '');
/** Whether a row's details already name its status as a word of their own. */
const names = (details: string, code: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(code)}(?![\\p{L}\\p{N}])`, 'iu').test(details);

/** An air waybill as the page's search box writes it: the three-digit prefix, a hyphen and the eight-digit serial. */
export function normalizeSolitairWaybill(raw: string): string {
  const trimmed = typeof raw === 'string' && raw.length <= 64 ? raw.trim() : '';
  const digits = /^[\d\s-]+$/.test(trimmed) ? digitsOf(trimmed) : '';
  if (!/^\d{11}$/.test(digits) || !hasMod7CheckDigit(digits.slice(3))) {
    throw new InvalidInputError(PROVIDER, 'Enter an air waybill: the airline’s three-digit prefix, then eight digits');
  }
  return `${digits.slice(0, 3)}-${digits.slice(3)}`;
}

/** A clock the page shows with `+0000`: the UTC column's instant, or the local column's wall clock. */
function clockText(value: unknown): string {
  const raw = text(value, 40);
  if (!raw) return '';
  if (!CLOCK.test(raw)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  return raw.replace(' ', 'T');
}

/** The row's instant: the page shows `action_date` as UTC, so a value without an offset is UTC. */
function instantOf(value: unknown): string {
  const raw = clockText(value);
  const time = raw ? isoTime(raw, 'utc') : null;
  if (!time) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  return time.iso;
}

/** The airport's wall clock, as the page's local column shows it: the digits read in UTC. */
function wallClockOf(value: unknown): string | undefined {
  const raw = clockText(value);
  if (!raw) return undefined;
  const wall = mislabeledWallTime(raw);
  if (!wall) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  return wall.slice(0, 19);
}

/** A reply that is not a success: only the page's "no tracking results" answer is not found. */
function readFailure(reply: Record<string, unknown>, status: number): never {
  const message = text(reply.message, 300);
  if (status === 400 && NO_RESULTS.test(message)) throw new NotFoundError(PROVIDER, `${PROVIDER} has no tracking results for this air waybill`);
  throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
}

/** The tracker's reply for one waybill, with the HTTP status it came with: the entry's rows newest first. */
export function parseSolitairReply(body: string, raw: string, status = 200): CarrierResult {
  const waybill = normalizeSolitairWaybill(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('error' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (status !== 200 || reply.error !== 0) readFailure(reply, status);
  if (!Array.isArray(reply.data_list) || reply.data_list.length > MAX_ENTRIES) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const entries = reply.data_list as unknown[];
  if (!entries.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid entry`);
  // The page names each entry's waybill; the entry must be the one asked.
  const entry = entries.find((item) => digitsOf(text(item.awb_no, 20)) === digitsOf(waybill))
    ?? (entries.length === 1 && !text(entries[0]!.awb_no, 20) ? entries[0] : undefined);
  if (!entry) throw new IndeterminateError(PROVIDER, entries.length ? `${PROVIDER} answered for another air waybill` : `${PROVIDER} returned no entry`);
  const rows = entry.messages ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; at: number; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const code = text(row.status, 80);
    const details = text(row.message, 500);
    // The page shows the row's status beside its details.
    const description = code && details && !names(details, code) ? `${code}: ${details}` : details || code;
    if (!description) continue;
    const time = instantOf(row.action_date);
    const local = wallClockOf(row.action_date_local);
    const location = text(row.airport, 120);
    const key = JSON.stringify([time, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ at: Date.parse(time), index: kept.length, event: { time, ...(local ? { local_time: local } : {}), description,
      ...(location ? { location } : {}), ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one instant keep the order the page lists them in.
  kept.sort((a, b) => b.at - a.at || a.index - b.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  // The page calls the waybill delivered when its delivery is confirmed, whatever its rows say.
  const delivered = entry.delivery_confirmed === true;
  const stage = delivered ? 'delivered' : lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: delivered ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    events,
  };
}
