/**
 * Mixpakk's tracker. The tracking page at mixpakk.hu posts the parcel id as `packageID` to
 * `apps.mxp.hu/nyomkovetes/query.php`, which answers `success` true and the parcel's statuses (`data`: each
 * with its wording as HTML, `message`, and its time in milliseconds since 1970, `timestamp`), or `success`
 * false and the message the page shows (`error_message`). A number it holds nothing for gets "A megadott
 * fuvarlevélszámon nem létezik küldemény", "no shipment exists under the given waybill number".
 *
 * The page subtracts the browser's UTC offset from `timestamp` before showing it in the browser's zone; the
 * adapter keeps `timestamp` as the instant it states.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { textFromHtml } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Mixpakk';
export const MIXPAKK_MAX_BYTES = 256 * 1024;
/** The tracker's message for a number it holds no parcel for. */
export const NOT_FOUND_MESSAGE = 'A megadott fuvarlevélszámon nem létezik küldemény';
const MAX_EVENTS = 300;
// Mixpakk publishes no layout: 5 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,40}$/;
// From 2000 to 2100, in milliseconds.
const EARLIEST = 946_684_800_000;
const LATEST = 4_102_444_800_000;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Access Denied|Attention Required)|g-recaptcha|h-captcha/i;

/** The statuses are Hungarian free text without codes, and no real reply has shown them yet: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };


/** A Mixpakk parcel id, upper case and without spaces. */
export function normalizeMixpakkNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} parcel ids are 5 to 40 letters and digits`);
  return number;
}

/** The statuses of the parcel asked for, newest first and once each. The reply does not repeat the number. */
export function parseMixpakkReply(body: string, raw: string): CarrierResult {
  normalizeMixpakkNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.success !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!reply.success) {
    if (textFromHtml(reply.error_message, 300) === NOT_FOUND_MESSAGE) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  const statuses = reply.data ?? [];
  if (!Array.isArray(statuses) || statuses.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of statuses`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const status of statuses) {
    if (!isRecord(status)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
    const description = textFromHtml(status.message, 300);
    if (!description) continue;
    // The page does arithmetic on it, so a string of digits works there too.
    const at = typeof status.timestamp === 'string' && /^\d{12,13}$/.test(status.timestamp) ? Number(status.timestamp) : status.timestamp;
    if (typeof at !== 'number' || !Number.isInteger(at) || at < EARLIEST || at > LATEST) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
    const time = new Date(at).toISOString();
    const key = JSON.stringify([time, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ time, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; statuses at the same time keep the reverse of the reply's order.
  const ordered = events.reverse().sort((a, b) => (a.time! < b.time! ? 1 : a.time! > b.time! ? -1 : 0));
  const latest = ordered[0]!;
  const lead = leadingScan(ordered, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    events: ordered,
  };
}
