/**
 * TDV Group's tracker. The tracking page at portal.tdv-group.com/tracktrace posts the expedition code as
 * `Search` to the client portal's `Portal.xsjs?cmd=Localizar_ReservaExt`, with no user or token. A known
 * expedition is HTTP 200 and its record: its number (`DocNum`), its steps oldest first (`TrackAndTrace`:
 * the status code `ClientStatus`, its wording `ClientStatusDesc`, and `Date` and `Time`), attached
 * documents (`Files`) and, when a partner carries it, the partner's number and tracking link (`link`). An
 * unknown code is HTTP 500 with the text "Expedição não encontrada".
 *
 * The page shows a step's date and time as they come, without a zone, so they are a wall clock.
 */
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, tdvStage } from './status.js';

export const PROVIDER = 'TDV Group';
// A record is a few kilobytes.
export const TDV_MAX_BYTES = 256 * 1024;
const MAX_STEPS = 200;
// The page's field takes 1 to 20 characters; TDV publishes no layout. Letters, digits and a few
// separators, with a digit.
const NUMBER = /^(?=[A-Z/._-]*\d)[A-Z0-9/._-]{3,20}$/;
/** The tracker's whole answer for an expedition it does not hold. */
export const NOT_FOUND_TEXT = 'Expedição não encontrada';
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected)|_cf_chl_opt|cf-turnstile|captcha/i;
// A day as "2026-03-14", "14-03-2026", "14/03/2026" or "14.03.2026", or "2026-03-14T00:00:00.000Z" for a day at midnight.
const YEAR_FIRST = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00(?::00(?:\.0+)?)?Z?)?$/;
const DAY_FIRST = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})$/;
// A time as "09:05", "9:05:30", or the four digits a SAP time field holds, "905" or "0905".
const CLOCK = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const DIGITS = /^(\d{1,2})(\d{2})$/;

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');

/** A TDV Group expedition code, upper case and without spaces, as the page's field sends it. */
export function normalizeTdvNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} expedition codes are 3 to 20 letters and digits`);
  return number;
}

/** Whether an HTTP 500 answer is the tracker's not-found text, and nothing else. */
export const isTdvNotFound = (body: string): boolean => body.trim() === NOT_FOUND_TEXT;

const pad = (value: string | number) => String(value).padStart(2, '0');

/** A step's day as `YYYY-MM-DD`, checked as a real date, or null. */
function readDay(value: unknown): string | null {
  const raw = text(value, 40);
  const iso = YEAR_FIRST.exec(raw);
  const dayFirst = iso ? null : DAY_FIRST.exec(raw);
  const parts = iso ? [iso[1], iso[2], iso[3]] : dayFirst ? [dayFirst[4], dayFirst[3], dayFirst[1]] : null;
  if (!parts) return null;
  const [year, month, day] = parts.map(Number) as [number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** A step's time of day as `HH:MM:SS`, `''` when it has none, or null when it cannot be read. */
function readTime(value: unknown): string | null {
  if (value === null || value === undefined) return '';
  const raw = text(value, 20);
  if (!raw) return '';
  const match = CLOCK.exec(raw) ?? DIGITS.exec(raw);
  if (!match) return null;
  const [hour, minute, second] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  if (hour > 23 || minute > 59 || second > 59) return null;
  return `${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

/** The partner that carries the expedition and its number there, from the record's link to the partner's tracking. */
function partner(link: unknown, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  if (!isRecord(link)) return {};
  const reference = text(link.trackingnumber, 64).toUpperCase().replace(/[\s-]+/gu, '');
  const url = text(link.url, 500);
  if (!/^[A-Z0-9]{4,40}$/.test(reference) || reference === number || !/^https?:\/\//i.test(url)
    || !url.toUpperCase().replace(/[\s-]+/gu, '').includes(reference)) return {};
  const carrier = carrierIdFromPartner('', url);
  return carrier && carrier !== 'tdv-group' && carrier !== 'unknown' ? { delivery_carrier: carrier, delivery_tracking_number: reference } : {};
}

/** The record for one expedition code: its steps newest first, staged by their codes. */
export function parseTdvReply(body: string, raw: string): CarrierResult {
  const number = normalizeTdvNumber(raw);
  if (BLOCKED.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  // The page reads an empty answer as not found too; the tracker has not been seen to give one.
  if (reply === null || reply === '') throw new IndeterminateError(PROVIDER, `${PROVIDER} returned an empty answer`);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const docNum = text(reply.DocNum, 64).toUpperCase();
  if (!docNum) throw new SchemaError(PROVIDER, `${PROVIDER} returned an expedition without its number`);
  if (docNum !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another expedition`);
  const steps: unknown = reply.TrackAndTrace ?? [];
  if (!Array.isArray(steps) || steps.length > MAX_STEPS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of steps`);

  const handoff = partner(reply.link, number);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  // Oldest first in the reply: read newest first, so steps on the same clock keep the newest on top.
  for (const step of [...(steps as unknown[])].reverse()) {
    if (!isRecord(step)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step`);
    const code = text(step.ClientStatus, 8).toUpperCase();
    const description = text(step.ClientStatusDesc, 200) || code;
    if (!description) continue;
    const day = readDay(step.Date);
    const time = readTime(step.Time);
    if (!day || time === null) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
    const local_time = time ? `${day}T${time}` : day;
    const key = JSON.stringify([local_time, code, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = tdvStage(code, description);
    events.push({ local_time, description, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) {
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed',
      ...(handoff.delivery_carrier ? { deliveryCarrier: handoff.delivery_carrier, deliveryTrackingNumber: handoff.delivery_tracking_number } : {}) });
  }

  // Newest first; a day without a time sorts as its first minute.
  const sortKey = (event: CarrierEvent) => event.local_time!.length === 10 ? `${event.local_time}T00:00:00` : event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...handoff,
    events,
  };
}
