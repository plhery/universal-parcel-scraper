/**
 * Optimus Courier's tracker. The tracking page at optimuscourier.ro/tracking posts the AWB, as `awb_nr`
 * with the action `awb_track` and the page's WordPress nonce, to `wp-admin/admin-ajax.php`. Its script
 * reads a JSON reply: `error` and `error_message` when the lookup fails, which code 2 does for an AWB the
 * tracker does not hold ("AWB-ul nu a fost gasit.") and code 403 for a nonce it no longer takes; otherwise
 * the AWB (`awb_nr`), its status (`status_id`, `status_name`), the recipient's town and county, the AWB's
 * date (`data`) and its scans (`history`: `date`, `title`), oldest first.
 *
 * The page shows the dates as they come, so a scan's date is a wall clock.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Optimus Courier';
// A reply is a few kilobytes; the page and its script bundle are larger.
export const OPTIMUS_MAX_BYTES = 256 * 1024;
const MAX_SCANS = 200;
// Optimus publishes no layout: 4 to 30 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,30}$/;
/** The error code of an AWB the tracker does not hold, and of a nonce it no longer takes. */
export const NOT_FOUND_CODE = 2;
export const EXPIRED_NONCE_CODE = 403;
// "2026-03-14 10:32:05", "14.03.2026 10:32", "14/03/2026 10:32" or "14-03-2026": a date, then a time or not.
const ISO_CLOCK = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const DAY_FIRST_CLOCK = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}),?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|sgcaptcha/i;

/**
 * Romanian status wordings, read without diacritics, in the order they are tried: a failed delivery or a
 * return before a delivery, as "nelivrat" or "retur livrat" name both.
 */
const WORDING_STAGES: readonly (readonly [RegExp, Stage])[] = [
  [/\banulat/, 'exception'],
  [/\bretur|\breturnat|\bexpeditor\b/, 'returned'],
  [/\bnelivrat|\bavizat|\brefuz|\babsent|\besuat|\bincercare|\bnu a putut/, 'failed_attempt'],
  [/\b(?:in|pentru) livrare\b|\bin curs de livrare\b|\bla curier pentru livrare\b/, 'out_for_delivery'],
  [/\blivrat/, 'delivered'],
  [/\b(?:awb|comanda) (?:emis|generat|creat|inregistrat)|\binregistrat|\bin asteptare\b|\bneridicat/, 'registered'],
  [/\b(?:preluat|ridicat)/, 'accepted'],
  [/\btranzit\b|\bdepozit\b|\bhub\b|\bsortare\b/, 'in_transit'],
];

// The tracking script's nonce, as LiteSpeed prints it into the page's script bundle.
const NONCE = /\bvar\s+NONCE\s*=\s*['"]([0-9a-f]{6,32})['"]/;
// The page's own scripts: a LiteSpeed bundle or a plugin's script, by `src` or LiteSpeed's deferred `data-src`.
const SCRIPT = /<script\b[^>]*?\b(?:data-)?src=["']((?:https:\/\/optimuscourier\.ro)?\/wp-content\/[^"'?#\s]+\.js)(?:\?[^"'#\s]*)?["']/gi;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const plain = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The stage an Optimus wording names, or undefined when it names none the adapter knows. */
export function optimusStage(wording: string): Stage | undefined {
  const words = plain(wording);
  return WORDING_STAGES.find(([pattern]) => pattern.test(words))?.[1];
}

/** Optimus's scans are names its staff keep, in Romanian, without codes. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => optimusStage(wording), gaps: [] };

/** The tracking script's nonce in a page or a script, or null when it has none. */
export function optimusNonce(source: string): string | null {
  return NONCE.exec(source)?.[1] ?? null;
}

/** The page's own scripts that may hold the nonce, LiteSpeed's bundles first, as absolute addresses. */
export function optimusScripts(page: string, origin: string): string[] {
  const found = [...new Set([...page.matchAll(SCRIPT)].map((match) => new URL(match[1]!, origin).href))];
  return [...found.filter((url) => url.includes('/litespeed/')), ...found.filter((url) => !url.includes('/litespeed/'))];
}

/** Whether the reply refuses the page's nonce, which a fresh page replaces. */
export function refusesNonce(body: string): boolean {
  try {
    const reply: unknown = JSON.parse(body);
    return isRecord(reply) && Number(reply.error) === EXPIRED_NONCE_CODE;
  } catch {
    return false;
  }
}

/** An Optimus AWB, upper case and without spaces. */
export function normalizeOptimusNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} AWBs are 4 to 30 letters and digits`);
  return number;
}

/** A scan's wall clock, from the layouts Romanian trackers write, checked as a real date and time. */
function wallClock(value: unknown): string {
  const written = text(value, 40);
  const iso = ISO_CLOCK.exec(written);
  const dayFirst = iso ? null : DAY_FIRST_CLOCK.exec(written);
  const parts = iso ? [iso[1], iso[2], iso[3], iso[4], iso[5], iso[6]] : dayFirst ? [dayFirst[3], dayFirst[2], dayFirst[1], dayFirst[4], dayFirst[5], dayFirst[6]] : null;
  if (!parts) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan date`);
  const [year, month, day] = parts.slice(0, 3).map(Number) as [number, number, number];
  const timed = parts[3] !== undefined;
  const [hour, minute, second] = timed ? parts.slice(3).map((part) => Number(part ?? 0)) as [number, number, number] : [0, 0, 0];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan date`);
  }
  const pad = (part: number) => String(part).padStart(2, '0');
  const date = `${year}-${pad(month)}-${pad(day)}`;
  return timed ? `${date}T${pad(hour)}:${pad(minute)}:${pad(second)}` : date;
}

/**
 * The tracker's reply for one AWB: its scans newest first, staged by their wording, and the parcel's stage
 * by its status name, else by its newest staged scan. Error code 2 is not found; a stale nonce or another
 * error is a refusal, which is inconclusive.
 */
export function parseOptimusReply(body: string, raw: string): CarrierResult {
  const number = normalizeOptimusNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.error !== undefined && reply.error !== null && reply.error !== 0 && reply.error !== '0') {
    if (Number(reply.error) === NOT_FOUND_CODE) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, Number(reply.error) === EXPIRED_NONCE_CODE
      ? `${PROVIDER} refused the page's session` : `${PROVIDER} refused the lookup with error ${cleanScalar(reply.error, 20)}`);
  }
  const awb = cleanScalar(reply.awb_nr, 64).toUpperCase().replace(/\s+/gu, '');
  if (!awb) throw new SchemaError(PROVIDER, `${PROVIDER} returned an AWB without its number`);
  if (awb !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another AWB`);
  const scans = reply.history ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_SCANS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  // The page colours the badge by a numeric status id; a digit string is read the same.
  const statusId = typeof reply.status_id === 'number' && Number.isInteger(reply.status_id) ? String(reply.status_id)
    : typeof reply.status_id === 'string' && /^\d{1,6}$/.test(reply.status_id.trim()) ? reply.status_id.trim() : null;
  if (statusId === null && reply.status_id !== undefined && reply.status_id !== null && reply.status_id !== '') {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const description = text(scan.title, 300);
    if (!description) continue;
    const local_time = wallClock(scan.date);
    const key = JSON.stringify([local_time, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const stage = optimusStage(description);
    events.push({ local_time, description, ...(stage ? { stage, stage_source: 'carrier_map' } : {}) });
  }
  // Newest first, as the page shows them: the reply lists the scans oldest first.
  events.reverse();
  const statusName = text(reply.status_name, 200);
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  const latest = events[0]!;
  const named = statusName ? optimusStage(statusName) : undefined;
  const lead = leadingScan(events, statusMap);
  const stage = named ?? (lead?.stage as Stage | undefined);
  // The recipient's town, then the county.
  const address = [text(reply.destinatar_localitate, 100), text(reply.destinatar_judet, 100)].filter(Boolean).join(', ');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    ...(statusId ? { provider_code: statusId } : {}),
    last_status_text: statusName || latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(address ? { receiver_address: address } : {}),
    events,
  };
}
