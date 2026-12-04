/**
 * Alil Post's tracker, the waybill form on alilpost.com. The page posts `{number, lang, scope}` as JSON to `/api/tracking`
 * twice. With scope `ops` the site answers `{events, carrier}`: Alil Post's own steps for the number, from its records,
 * and whether to ask the carriers next, which it does when the parcel has left Israel or its records do not hold the
 * number. With scope `carrier` it answers `{events}`, the carrier's scans, or an `error` sentence when it could not get
 * them. The page lists Alil Post's steps, then the carrier's, each in the order they happened, and draws a row's
 * `message`, `datetime`, `country` and `city`, with `source` (`ops` or `carrier`) heading each group. Only the
 * English wording is asked for: the shared wording rules read no Hebrew.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Alil Post';
export const ALIL_POST_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The form takes up to 64 characters; taken here as 5 to 40 letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// "2026-03-10 15:30:00", or with slashes or a T; or "10.03.2026 15:30:00". Seconds optional.
const ISO_CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,6})?$/;
const DOTTED_CLOCK = /^(\d{1,2})\.(\d{1,2})\.(\d{4}),? (\d{1,2}):(\d{2})(?::(\d{2}))?$/;
// No wording of the firm's own has been seen: rows take the shared wording rules alone.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => clean(value, max);
const pad = (value: string | number) => String(value).padStart(2, '0');

/** An Alil Post waybill, upper case and without spaces. */
export function normalizeAlilPostNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's wall clock. The site writes no zone, and rows are written in Israel and in the carrier's country. */
function wallClock(value: unknown): string {
  const written = text(value, 40);
  const iso = ISO_CLOCK.exec(written);
  const dotted = iso ? null : DOTTED_CLOCK.exec(written);
  if (!iso && !dotted) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  const [year, month, day, hour, minute, second] = (iso
    ? [iso[1], iso[2], iso[3], iso[4], iso[5], iso[6]]
    : [dotted![3], dotted![2], dotted![1], dotted![4], dotted![5], dotted![6]]).map((part) => Number(part ?? 0)) as
    [number, number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour
    || minute > 59 || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

/** A wording the site relays twice over, "X X", once. */
function once(message: string): string {
  const half = (message.length - 1) / 2;
  return Number.isInteger(half) && half > 0 && message[half] === ' ' && message.slice(0, half) === message.slice(half + 1)
    ? message.slice(0, half) : message;
}

/** The site's JSON answer, or a schema error for anything else. */
function readAnswer(body: string): Record<string, unknown> {
  let reply: unknown;
  try {
    reply = JSON.parse(body.trim());
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  return reply;
}

/** The sentence the site answers with when it could not complete a lookup, if the body is one. */
export function alilPostError(body: string): string | undefined {
  try {
    const reply: unknown = JSON.parse(body.trim());
    return isRecord(reply) && typeof reply.error === 'string' && reply.error.trim() ? text(reply.error, 300) : undefined;
  } catch {
    return undefined;
  }
}

function rowsOf(reply: Record<string, unknown>): unknown[] {
  if (!Array.isArray(reply.events) || reply.events.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);
  return reply.events;
}

/**
 * The answer for scope `ops`: Alil Post's own steps and whether the carriers come next. No step, with the carriers to
 * ask, means Alil Post's records hold no order under the number; the page would ask the carriers with the number
 * itself, and they answer for their own shipments under it. No step without the carriers to ask is an order Alil Post
 * holds that has no step yet.
 */
export function parseAlilPostOps(body: string, raw: string): { rows: unknown[]; carrier: boolean } {
  normalizeAlilPostNumber(raw);
  const reply = readAnswer(body);
  if (typeof reply.error === 'string') throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  const rows = rowsOf(reply);
  if (reply.carrier !== undefined && typeof reply.carrier !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const carrier = reply.carrier === true;
  if (!rows.length && carrier) throw new NotFoundError(PROVIDER, `${PROVIDER} holds no order under this number`);
  if (!rows.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  return { rows, carrier };
}

/** The answer for scope `carrier`: the scans of the carrier that took the parcel on. */
export function parseAlilPostCarrier(body: string): unknown[] {
  const reply = readAnswer(body);
  if (typeof reply.error === 'string') throw new IndeterminateError(PROVIDER, `${PROVIDER} could not get the carrier's scans`);
  return rowsOf(reply);
}

/**
 * The parcel's rows newest first, on their wall clocks, from Alil Post's steps followed by the carrier's, as the page
 * lists them. `truncated` when the site could not get the carrier's scans of a parcel that has left Israel: the page
 * then shows Alil Post's steps alone.
 */
export function alilPostResult(rows: readonly unknown[], truncated = false): CarrierResult {
  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  rows.forEach((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = once(text(row.message, 1000)).slice(0, 500);
    // A row without wording or a clock says nothing that can be placed among the others.
    if (!description || !text(row.datetime, 40)) return;
    const local = wallClock(row.datetime);
    const location = [text(row.city, 80), text(row.country, 60)].filter(Boolean).join(', ');
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) return;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    kept.push({ index, event: { local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  });
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one clock keep the page's order, oldest first, reversed.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || b.index - a.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(truncated ? { history_truncated: true } : {}),
    events,
  };
}
