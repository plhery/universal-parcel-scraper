/**
 * Conwest Logistics's tracker, `POST /u/selectTTrackRecordInfo` with the numbers as JSON `id`. Its reply is `code`
 * and `data`, keyed by the numbers found, each a list of scans newest first: a code (`status`), a wall clock
 * (`acceptTime`) and a wording (`acceptStation`). A number it holds nothing for gets code 10148 with the message
 * "跟踪号:<number>无物流信息" ("no tracking information").
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { conwestStage, statusMap } from './status.js';

export const PROVIDER = 'Conwest Logistics';
export const CONWEST_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
const NOT_FOUND = '10148';
const CHALLENGE = /captcha|cloudflare|access denied|request rejected|验证码/i;
const CLOCK = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;

/** A number as the tracking box sends it: letters, digits and hyphens, without spaces or the commas between numbers. */
export function normalizeConwestNumber(raw: string): string {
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

/** A scan, staged by its code, or by its wording when the code has no stage. */
function scan(row: unknown): CarrierEvent | null {
  if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
  const description = textFromHtml(row.acceptStation, 300);
  if (!description) return null;
  const local = wallClock(row.acceptTime);
  if (!local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  const code = clean(row.status, 20);
  const coded = conwestStage(code);
  const staged = coded ? { stage: coded, source: 'carrier_map' } : classifyWording(description, 'in_transit');
  return { local_time: local, description, ...(code ? { provider_code: code } : {}),
    ...(staged.source === 'none' ? {} : { stage: staged.stage, stage_source: staged.source }) };
}

/** The parcel's scans, newest first, with the stage of the newest staged scan. */
export function parseConwestReply(text: string, raw: string): CarrierResult {
  const number = normalizeConwestNumber(raw);
  const asked = normalizeTrackingNumber(number);
  const body = reply(text);
  const code = typeof body.code === 'string' || typeof body.code === 'number' ? String(body.code) : '';
  if (code === NOT_FOUND) {
    // The message names the number it holds nothing for.
    const message = clean(body.message, 200);
    if (normalizeTrackingNumber(message).includes(asked)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  if (code !== '200') throw new IndeterminateError(PROVIDER, `${PROVIDER} could not read the number (code ${clean(code, 20)})`);
  const entries = isRecord(body.data) ? Object.entries(body.data) : [];
  if (entries.length !== 1) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of parcels`);
  const [key, rows] = entries[0]!;
  if (normalizeTrackingNumber(clean(key, 64)) !== asked) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    const event = scan(row);
    if (!event) continue;
    const key = JSON.stringify([event.local_time, event.provider_code, event.description]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without scans`, { reason: 'listed' });
  // Newest first, as the reply lists them; its order breaks ties.
  events.reverse().sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description ?? null,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
