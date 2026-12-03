/**
 * Mailex's tracker. The tracking form on mailexglobal.com posts `q=s` and the air waybill as `order_no`
 * to `www.mailexglobal.com/hawb/data.php`, which answers JSON: `error_code` 0 with the Korea Post number
 * the parcel travels under in Korea (`result.tracking_no`), 3 with "검색된 데이타가 없습니다" (no data
 * found) for a waybill it does not hold, and 1 with "입력 값이 유효하지 않습니다" (the input is not valid)
 * for a query it refuses. The page then opens Korea Post's tracking for that number: Mailex keeps no scans
 * of its own.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Mailex';
// A reply is a few dozen bytes.
export const MAILEX_MAX_BYTES = 64 * 1024;
// The air waybill: eleven digits, printed 2011-00-00000 on the waybill the site shows.
const NUMBER = /^\d{11}$/;
// The numbers Korea Post's tracker takes: thirteen-digit domestic numbers and international postal items.
const KOREA_POST = /^(?:\d{13}|[A-Z]{2}\d{9}[A-Z]{2})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access Denied|403 Forbidden)|captcha/i;
const NOT_FOUND = 3;

/** A Mailex air waybill, without the spaces and hyphens it is printed with. */
export function normalizeMailexNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} air waybills are eleven digits`);
  return number;
}

/** The reply's code, which the page compares loosely: a number or its digits. */
function codeOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^\d{1,4}$/.test(value.trim())) return Number(value.trim());
  return null;
}

/**
 * The tracker's answer for one waybill. Mailex holds no scans, so a waybill it knows is a parcel without
 * history of its own that names Korea Post and the number Korea Post tracks it under.
 */
export function parseMailexReply(body: string, raw: string): never {
  const number = normalizeMailexNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const code = codeOf(reply.error_code);
  if (code === null) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without its code`);
  if (code === NOT_FOUND) throw new NotFoundError(PROVIDER);
  // 1 is a refused query, which an eleven-digit waybill should not get; any other code says nothing of the parcel.
  if (code !== 0) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  const result = reply.result;
  const onward = isRecord(result) && typeof result.tracking_no === 'string' && result.tracking_no.length <= 64
    ? result.tracking_no.toUpperCase().replace(/[\s-]+/gu, '') : '';
  if (!/^[A-Z0-9]{4,40}$/.test(onward)) throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without the onward number`);
  // The page opens Korea Post's tracking with whatever it gets; only a number of Korea Post's names Korea Post.
  if (KOREA_POST.test(onward) && onward !== number) {
    throw new NoHistoryError(PROVIDER, `${PROVIDER} hands the parcel to Korea Post`, {
      reason: 'listed', deliveryCarrier: 'korea-post', deliveryTrackingNumber: onward,
    });
  }
  throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed', ...(onward !== number ? { deliveryTrackingNumber: onward } : {}) });
}
