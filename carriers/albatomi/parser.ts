/**
 * Albatomi's tracking page, albatomi.ro/tracking. Its form opens the page with the AWB as `awb`, and the server
 * writes the answer into the page: the field (`#awb`) holds the AWB asked, and an alert below it says "AWB-ul nu a
 * fost găsit. …" for one Albatomi does not hold. No parcel's page is known, so a page that shows anything else is
 * left unread and reported as a page to learn.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { load } from '../../core/transport/html.js';
import { clean } from '../../core/transport/text.js';

export const PROVIDER = 'Albatomi';
// The page is about 190 kB.
export const ALBATOMI_MAX_BYTES = 1024 * 1024;
// The form takes 6 to 40 characters, and its example is 17 letters and digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const NOT_FOUND = /^AWB-ul\s+nu\s+a\s+fost\s+g[aă]sit\./iu;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf/i;

/** An Albatomi AWB, upper case and without spaces. */
export function normalizeAlbatomiNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} AWBs are 6 to 40 letters and digits`);
  return number;
}

/** What the page says of one AWB: that Albatomi does not hold it, or something this adapter cannot read. */
export function readAlbatomiPage(html: string, raw: string): never {
  const number = normalizeAlbatomiNumber(raw);
  const $ = load(html);
  const field = $('form[action="/tracking"] input[name="awb"]');
  if (field.length !== 1) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its tracking form`);
  }
  if (clean(String(field.attr('value') ?? ''), 64).toUpperCase().replace(/\s+/gu, '') !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another AWB`);
  }
  const alert = clean($('[role="alert"]').first().find('p').first().text(), 200);
  if (NOT_FOUND.test(alert)) throw new NotFoundError(PROVIDER);
  // Another alert may be a failed lookup.
  if (alert) throw new IndeterminateError(PROVIDER, `${PROVIDER} could not complete the lookup`);
  throw new SchemaError(PROVIDER, `${PROVIDER} shows an answer this adapter does not know`);
}
