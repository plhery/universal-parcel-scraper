/**
 * Brics56's tracker, `GET /api/peex.php?lang=…&no=…`, which relays the 3PE Express ERP behind its site. Its reply
 * is `ok` and `results`, one per number asked: the number (`orderNo`), and for a number it holds, a summary
 * (`status`, the newest scan's `time`, `descEn` and `loc`) and the scans (`tracks`, each `time`, `desc`, `descEn`
 * and `location`). A number it holds nothing for is a result with `ok` false and `msg` "notfound".
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap } from './status.js';

export const PROVIDER = 'Brics56';
export const BRICS_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
const CHALLENGE = /captcha|cloudflare|access denied|request rejected|验证码/i;
const CLOCK = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;
// The summary's delivered status, as the tracking page marks it.
const DELIVERED = /已签收|Entregue|Delivered/i;

/** A number as the tracking page sends it: letters, digits and hyphens, without spaces or the commas between numbers. */
export function normalizeBricsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 60 ? raw.replace(/\s+/g, '').toUpperCase() : '';
  if (!/^[A-Z0-9-]{6,40}$/.test(number) || !/\d/.test(number)) {
    throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are six to forty letters and digits`);
  }
  return number;
}

function reply(text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    if (CHALLENGE.test(text)) throw new ChallengeError(PROVIDER, `${PROVIDER} asked for a verification`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(parsed)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  return parsed;
}

/** A scan's wall clock, `2024-03-14 16:42:05`, checked as a real date and time. */
function wallClock(value: unknown): string | null {
  const match = typeof value === 'string' ? CLOCK.exec(value.trim()) : null;
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) return null;
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${match[6] ?? '00'}`;
}

/** A scan in English, as the page shows it, with the wording it was written in when that differs. */
function scan(row: unknown): CarrierEvent | null {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
  const english = textFromHtml(row.descEn, 300);
  const written = textFromHtml(row.desc, 300);
  const description = english || written;
  if (!description) return null;
  const local = wallClock(row.time);
  if (!local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  const location = textFromHtml(row.location, 120);
  const staged = classifyWording(description, 'in_transit');
  const original = english && written && written !== english ? written : '';
  return { local_time: local, description, ...(original ? { original_description: original } : {}), ...(location ? { location } : {}),
    ...(staged.source === 'none' ? {} : { stage: staged.stage, stage_source: staged.source }) };
}

/** The parcel's scans, newest first, led by the newest staged scan unless the summary says it was delivered. */
export function parseBricsReply(text: string, raw: string): CarrierResult {
  const number = normalizeBricsNumber(raw);
  const asked = normalizeTrackingNumber(number);
  const body = reply(text);
  if (body.ok !== true) {
    if (body.msg === 'notfound') throw new NotFoundError(PROVIDER);
    // "auth" is a relay without its ERP account, "empty" a request without a number.
    throw new IndeterminateError(PROVIDER, `${PROVIDER} could not read the number (${clean(body.msg, 20) || 'no message'})`);
  }
  const results = body.results;
  if (!Array.isArray(results) || results.length !== 1 || !isRecord(results[0])) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of parcels`);
  }
  const result = results[0];
  if (normalizeTrackingNumber(clean(result.orderNo, 64)) !== asked) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  if (result.ok !== true) {
    if (result.msg === 'notfound') throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} could not read the number`);
  }
  const tracks = result.tracks ?? [];
  if (!Array.isArray(tracks) || tracks.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of tracks) {
    const event = scan(row);
    if (!event) continue;
    const key = JSON.stringify([event.local_time, event.description, event.location]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  const summary = isRecord(result.summary) ? result.summary : {};
  const status = textFromHtml(summary.status, 80);
  // A parcel listed without its scans still shows its newest one in the summary.
  if (!events.length && summary.time != null) {
    const newest = scan({ time: summary.time, descEn: summary.descEn, location: summary.loc });
    if (newest) events.push(newest);
  }
  const summarized = !status ? null : DELIVERED.test(status) ? { stage: 'delivered' as Stage, source: 'carrier_map' }
    : classifyWording(status, 'in_transit');
  const fromStatus = summarized && summarized.source !== 'none' ? { stage: summarized.stage, source: summarized.source } : null;
  if (!events.length && !fromStatus) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without scans`, { reason: 'listed' });
  // Newest first, whatever order the reply lists them in; its order breaks ties, newest first.
  events.reverse().sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0];
  // A delivery the summary states stands; otherwise the newest staged scan leads, then the summary's status.
  const lead = fromStatus?.stage === 'delivered' ? undefined : leadingScan(events, statusMap);
  const stage = (lead?.stage as Stage | undefined) ?? fromStatus?.stage;
  const source = lead?.stage ? lead.stage_source ?? 'carrier_map' : fromStatus?.source ?? 'carrier_map';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest?.description ?? status ?? null,
    last_update: null,
    ...(latest ? { last_update_local: latest.local_time! } : {}),
    expected_delivery: null,
    events,
    ...(events.length ? {} : { summary_only: true }),
  };
}
