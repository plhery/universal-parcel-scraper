/**
 * Albatomi's tracker. The home page at albatomi.ro is a Laravel page whose tracking form posts the AWB, with the
 * session's CSRF token, to `/tracking-awb`. The reply is JSON: `success` true with the parcel's status as words
 * (`status`) and, when a vehicle carries it, that vehicle's position (`position.coordinate`), or `success` false
 * with a message the page shows instead, "AWB-ul nu a fost găsit." for a number it does not hold. The page shows
 * the status alone, without a date, and no history; the reply does not repeat the number.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Albatomi';
// The home page is about 35 kB and a reply under 1 kB.
export const ALBATOMI_MAX_BYTES = 256 * 1024;
// Albatomi publishes no layout: 5 to 30 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,30}$/;
// The tracker's message for an AWB it does not hold: "AWB-ul nu a fost găsit."
const NOT_FOUND = /^AWB-ul\s+nu\s+a\s+fost\s+g[aă]sit\.?$/iu;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf/i;

/** Albatomi's statuses are free Romanian text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** An Albatomi AWB, upper case and without spaces. */
export function normalizeAlbatomiNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} AWBs are 5 to 30 letters and digits`);
  return number;
}

/** The session's CSRF token, from the tracking form or the page's meta tag. */
export function readAlbatomiToken(html: string): string {
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const token = /<input\s+type="hidden"\s+name="_token"\s+value="([A-Za-z0-9]{20,100})"/.exec(html)?.[1]
    ?? /<meta\s+name="csrf-token"\s+content="([A-Za-z0-9]{20,100})"/.exec(html)?.[1];
  if (!token || !/id="trackingForm"/.test(html)) throw new SchemaError(PROVIDER, `${PROVIDER} page has no tracking form`);
  return token;
}

/** The status of one AWB, from the reply to the tracking form; HTTP 422 is the form refusing the AWB. */
export function parseAlbatomiReply(body: string, raw: string, httpStatus = 200): CarrierResult {
  normalizeAlbatomiNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (httpStatus === 422) {
    // Laravel lists a field the form refused under its name.
    if (isRecord(reply.errors) && reply.errors.AWB !== undefined) throw new InvalidInputError(PROVIDER, `${PROVIDER} does not take this AWB`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid refusal`);
  }
  if (reply.success === false) {
    const message = typeof reply.message === 'string' ? clean(reply.message, 300) : '';
    if (NOT_FOUND.test(message)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} could not complete the lookup`);
  }
  if (reply.success !== true) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without its outcome`);
  if (reply.status !== null && reply.status !== undefined && typeof reply.status !== 'string') {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
  }
  const status = typeof reply.status === 'string' ? clean(reply.status, 300) : '';
  // A parcel the tracker holds without a status yet; the vehicle's position is not read.
  if (!status) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  const worded = classifyWording(status, 'in_transit');
  const staged = worded.source !== 'none';
  return {
    status: staged ? languageStageStatus(worded.stage) : 'unknown',
    ...(staged ? { current_stage: worded.stage, current_stage_source: worded.source } : {}),
    last_status_text: status,
    last_update: null,
    expected_delivery: null,
    summary_only: true,
    events: [],
  };
}
