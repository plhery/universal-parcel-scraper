/**
 * Go Rush's tracking box. Its home page asks `api/orders/track/<number>` and draws the reply's `trackingNumber`
 * and `history`: rows with a status (`statusHistory`), a `reason` and the instant they were written
 * (`dateUpdated`), which the page shows in Brunei time. A number it does not hold gets HTTP 404 with an error.
 *
 * Like the page, the reader drops rows whose status the page does not show, internal notes that only say a
 * record was updated and rows after the delivery. It reads nothing else from the reply: the order's other
 * fields, such as the recipient's, are never kept.
 */
import { NoHistoryError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime, type ParsedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { isGoRushStatus, statusMap } from './status.js';

export const PROVIDER = 'Go Rush';
export const GO_RUSH_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 400;
// The box takes any text; its own example reads GR and nine digits.
const NUMBER = /^(?=[A-Za-z-]*\d)[A-Za-z0-9-]{6,32}$/;
// The page's test for an internal note: a reason without a status that says something was updated.
const INTERNAL_NOTE = /\bupdated\b/i;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Go Rush tracking number, without surrounding spaces. */
export function normalizeGoRushNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.trim() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 32 letters, digits and dashes`);
  return number;
}

/** A row's instant: an ISO time with its offset, or epoch milliseconds. */
function readInstant(raw: unknown): ParsedTime | null {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < Date.UTC(2000, 0, 1) || raw > Date.UTC(2100, 0, 1)) return null;
    return { iso: new Date(raw).toISOString().replace('.000Z', 'Z'), timestamp: raw };
  }
  return explicitOffsetTime(raw);
}

/** The tracking number's rows, newest first. */
export function parseGoRushReply(body: string, raw: string): CarrierResult {
  normalizeGoRushNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || !text(reply.trackingNumber, 64)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const rows = reply.history ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; at: number; index: number }[] = [];
  rows.forEach((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const status = text(row.statusHistory, 80);
    const reason = text(row.reason, 300);
    const shownReason = reason && reason.toUpperCase() !== 'N/A' ? reason : '';
    if (status ? !isGoRushStatus(status) : !shownReason || INTERNAL_NOTE.test(shownReason)) return;
    const instant = readInstant(row.dateUpdated);
    if (!instant) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const code = status || 'Failed';
    const description = shownReason ? `${code}: ${shownReason}` : code;
    const key = JSON.stringify([instant.timestamp, description]);
    if (seen.has(key)) return;
    seen.add(key);
    const stage = statusMap.stage(code, description);
    kept.push({ at: instant.timestamp, index, event: { time: instant.iso, description, provider_code: code,
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) } });
  });
  // Oldest first, as the page orders them, and nothing after the delivery.
  kept.sort((a, b) => a.at - b.at || a.index - b.index);
  const delivered = kept.findIndex(({ event }) => event.stage === 'delivered');
  const events = (delivered < 0 ? kept : kept.slice(0, delivered + 1)).reverse().map(({ event }) => event);
  // The tracking number is booked, but without a row the page shows.
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    events,
  };
}
