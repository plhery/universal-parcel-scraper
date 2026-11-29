import type { HualeiRow, HualeiTenant } from '../gzyl/hualei.js';
import { correiosStatusLength, runbailStage } from './status.js';

export const PROVIDER = 'Runbai';
export const RUNBAIL_ORIGIN = 'http://rb.hlsz56.com:8082';

// What Correios's rows carry from its page: its comments and the link asking for the recipient's
// tax document, which ends the row.
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
const DOCUMENT_REQUEST = /\bInformar n\S{0,2} do documento[\s\S]*$/i;
// The route Correios gives a transfer: "de País em CHINA / para País em … / BR".
const ROUTE = /^de\s.*\spara\s/iu;
// GBK has no room for ç, ã, â or õ: Correios's words lose them to question marks, and these come back.
const LOST_LETTERS: readonly (readonly [RegExp, string])[] = [
  [/(?<=\p{L})\?\?o\b/gu, 'ção'], [/(?<=\p{L})\?\?es\b/gu, 'ções'], [/\b([Nn])\?o\b/gu, '$1ão'],
  [/\b([Tt])r\?nsito\b/gu, '$1rânsito'], [/\b([Ee])ndere\?o\b/gu, '$1ndereço'],
];
// A clause of a relayed China Post scan that names a courier or gives a phone.
const CONTACT = /电话|手机|致电|联系|电联|热线|投诉|快递员|投递员|揽投员|揽收员|收寄员|派送员|派件员|收派员|配送员|业务员|司机|姓名|签收人|代收人|收件人|收货人|\d{7,}/u;
// China Post's scans of the destination's post and of offices of exchange abroad.
const ABROAD = /寄达地|寄达国|境外/u;
const CHINESE = /[一-鿿]/u;

/**
 * Correios's row as the line copies it, on one line: without its page's comments and link, its
 * letters back, and the status apart from the sentence after it, or from the deadline that ends
 * it ("até …"). The route of a transfer goes.
 */
function correiosWording(content: string): string {
  const text = LOST_LETTERS.reduce((value, [lost, letter]) => value.replace(lost, letter),
    content.replace(COMMENT, ' ').replace(DOCUMENT_REQUEST, '')).replace(/\s+/g, ' ').trim();
  const length = correiosStatusLength(text);
  if (!length) return text;
  const status = text.slice(0, length);
  const detail = text.slice(length).replace(/^[\s.,;:-]+|[\s.]+$/g, '');
  if (!detail || ROUTE.test(detail)) return status;
  return /^\p{Ll}/u.test(detail) ? `${status} ${detail}` : `${status}. ${detail}`;
}

/** China Post's wording without the clauses that name its courier or give a phone; a comma in a bracketed office ends none. */
function chinaPostWording(content: string): string {
  return content.split(/(?<=[，,；;])(?![^【】]*】)/u).filter((clause) => !CONTACT.test(clause)).join('')
    .replace(/[\s,，；;]+$/u, '');
}

/**
 * A row's wording. The line copies Correios's rows with their page's markup and China Post's
 * acceptance with the courier and his phone: both are read without them.
 */
export function splitRunbailRow(content: string, location: string): { content: string; location: string } {
  return { content: CHINESE.test(content) ? chinaPostWording(content) : correiosWording(content), location };
}

/**
 * A row's clock. Runbai's own rows and China Post's in China are on the platform's Beijing clock,
 * and so are Correios's copies of the posting in China, which come without a place. The rows of
 * the destination's post, placed in Latin letters or worded as China Post words its scans
 * abroad, keep their wall clock.
 */
export function runbailClock({ content, location }: HualeiRow): 'platform' | 'wall' {
  const place = location.trim();
  return (/[A-Za-z]/.test(place) && place.toUpperCase() !== 'CN') || ABROAD.test(content) ? 'wall' : 'platform';
}

/**
 * Runbai's tenant of the Hualei platform. Its line to Brazil posts parcels with China Post under a
 * registered number, the record's tracking number, and copies China Post's and Correios's scans.
 */
export const RUNBAIL: HualeiTenant = {
  carrier: 'runbail', provider: PROVIDER, origin: RUNBAIL_ORIGIN, stage: runbailStage, split: splitRunbailRow, clock: runbailClock,
};
