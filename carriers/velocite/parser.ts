/**
 * Vélocité's tracker. The tracking box on velocite.ch asks `dispo.velocite.ch/api/apitrack.php` for a code
 * (`nb`, "123-1234567") in French (`lang`), and the dispatch answers one JSON object: the job's status
 * (`status`), its date (`date`) and a signature (`signature`), which the page lists as "Statut", "Date" and
 * "Signature". A code it does not hold gets its own wording in `status` and an empty date. PHP notices can
 * come before the object, as they do for that reply.
 *
 * The answer is the job's current status, not its history. The signature is read where it is the signer's
 * name, and never where it is a picture.
 */
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Vélocité';
export const VELOCITE_MAX_BYTES = 64 * 1024;
// The tracker asks for three digits, a hyphen and seven digits; a hyphen typed elsewhere is another code.
const NUMBER = /^(\d{3})-?(\d{7})$/;
// PHP's notices, as its HTML error display writes them: "<br />\n<b>Warning</b>:  … on line <b>57</b><br />".
const PHP_NOTICE = /<br \/>\s*<b>[A-Za-z ]{1,40}<\/b>:[^\n]*?<br \/>\s*/g;
// "L'envoi n'a pas été trouvé. Appelez vélocité …", the dispatch's wording for a code it does not hold.
const NOT_FOUND = /n['’]a pas été trouvé/i;
// "Votre numéro semble mal saisi, il doit être de la forme 123-1234567.", for a code of another layout.
const MISTYPED = /mal saisi|de la forme/i;
// A date as the dispatch may write it: "2026-03-14 10:32:05", "14.03.2026 10:32" or "14/03/2026", with or without the time.
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2})[:h](\d{2})(?::(\d{2}))?)?$/;
const SWISS_DATE = /^(\d{1,2})[./](\d{1,2})[./](\d{4})(?:,?\s+(?:à\s+)?(\d{1,2})[:h](\d{2})(?::(\d{2}))?)?$/;

const text = (value: string, max: number) => clean(value.replace(/<[^>]*>/g, ' '), max);

/** A Vélocité code with its hyphen, as the tracker asks for it. */
export function normalizeVelociteNumber(raw: string): string {
  const typed = typeof raw === 'string' && raw.length <= 64 ? raw.trim().replace(/[‐-―]/gu, '-').replace(/\s+/gu, '') : '';
  const match = NUMBER.exec(typed);
  if (!match) throw new InvalidInputError(PROVIDER, `${PROVIDER} codes are three digits, a hyphen and seven digits`);
  return `${match[1]}-${match[2]}`;
}

/** The date as a wall clock, or the day alone without a time; null for MySQL's empty date. */
function readDate(value: string): string | null {
  if (/^0{4}-0{2}-0{2}/.test(value)) return null;
  const iso = ISO_DATE.exec(value);
  const swiss = iso ? null : SWISS_DATE.exec(value);
  if (!iso && !swiss) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid date`);
  const [year, month, day] = iso ? [iso[1], iso[2], iso[3]].map(Number) as [number, number, number]
    : [swiss![3], swiss![2], swiss![1]].map(Number) as [number, number, number];
  const [hour, minute, second] = (iso ? iso.slice(4, 7) : swiss!.slice(4, 7)).map((part) => (part === undefined ? undefined : Number(part)));
  const check = new Date(Date.UTC(year, month - 1, day, hour ?? 0, minute ?? 0, second ?? 0));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
    || (hour !== undefined && (check.getUTCHours() !== hour || minute! > 59 || (second ?? 0) > 59))) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid date`);
  }
  const pad = (part: number) => String(part).padStart(2, '0');
  const calendar = `${year}-${pad(month)}-${pad(day)}`;
  return hour === undefined ? calendar : `${calendar}T${pad(hour)}:${pad(minute!)}:${pad(second ?? 0)}`;
}

/** The dispatch's JSON object, after any PHP notices before it. */
function payloadOf(body: string): Record<string, unknown> {
  const rest = body.replace(PHP_NOTICE, '').trim();
  let payload: unknown;
  try {
    payload = JSON.parse(rest);
  } catch {
    // A page in place of the object is a block or an error page, not an answer about the code.
    if (/<(?:!doctype|html|body|head|title)\b/i.test(rest)) throw new TransportError(PROVIDER, `${PROVIDER} answered with a page instead of its tracker`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(payload) || typeof payload.status !== 'string' || typeof payload.date !== 'string') {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  return payload;
}

// A name alone: no tag, address or data of a picture, which the page's list would draw as well.
const SIGNER = /^\p{L}[\p{L}\p{M} .,'’()-]{1,79}$/u;

/** The job's status and its date, as one summary, with who signed for a delivery. */
export function parseVelociteReply(body: string, raw: string): CarrierResult {
  normalizeVelociteNumber(raw);
  const payload = payloadOf(body);
  const status = text(payload.status as string, 300);
  const date = clean(payload.date, 40);
  if (!date && NOT_FOUND.test(status)) throw new NotFoundError(PROVIDER);
  if (MISTYPED.test(status)) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the code's layout`);
  if (!status) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without a status`);

  const local = date ? readDate(date) : null;
  const worded = classifyWording(status, 'in_transit');
  const stage = worded.source !== 'none' ? worded.stage : undefined;
  const events: CarrierEvent[] = local ? [{ local_time: local, description: status,
    ...(stage ? { stage, stage_source: worded.source } : {}) }] : [];
  const signer = stage === 'delivered' && typeof payload.signature === 'string' ? payload.signature.trim() : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: worded.source } : {}),
    last_status_text: status,
    last_update: null,
    ...(local ? { last_update_local: local } : {}),
    expected_delivery: null,
    ...(SIGNER.test(signer) ? { signed_by: signer } : {}),
    summary_only: true,
    events,
  };
}
