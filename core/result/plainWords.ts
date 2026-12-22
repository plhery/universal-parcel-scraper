/** A carrier's words as plain text: some feeds hand on the HTML their web page shows, tags and entities included. */
import { isRecord } from '../types.js';

const NAMED: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  bull: '•', hellip: '…', euro: '€', trade: '™', rarr: '→', OElig: 'Œ', oelig: 'œ', Scaron: 'Š', scaron: 'š', Yuml: 'Ÿ',
};
// HTML's names for U+00A1 to U+00FF, in order.
const LATIN = ('iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 '
  + 'ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml '
  + 'ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig '
  + 'ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute '
  + 'thorn yuml').split(' ');
const ENTITY = /&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z][a-z\d]{1,7}));/gi;

function character(entity: string, decimal?: string, hex?: string, name?: string): string {
  if (name) return Object.hasOwn(NAMED, name) ? NAMED[name]! : LATIN.includes(name) ? String.fromCharCode(0xa1 + LATIN.indexOf(name)) : entity;
  const code = decimal ? Number(decimal) : Number.parseInt(hex!, 16);
  if (code === 9 || code === 10 || code === 13 || code === 160) return ' ';
  return code < 32 || (code >= 127 && code < 160) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? entity : String.fromCodePoint(code);
}

// The tags that dress a sentence, those that also part two of them first.
const BREAKING = 'br|p|div|li|ul|ol|table|tbody|thead|tr|td|th|h[1-6]|hr';
const ATTRIBUTES = String.raw`(?:\s+[a-z][\w:-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+))+`;
const TAG = new RegExp(String.raw`<(/?)((${BREAKING})|a|abbr|b|big|center|em|font|i|img|label|small|span|strong|sub|sup|u)(${ATTRIBUTES})?\s*(/?)>`, 'gi');
// A link a feed's length limit cut in its address.
const CUT_LINK = /<a\s+[a-z][\w:-]*\s*=\s*(?:"[^"]*|'[^']*)$/i;

// Links the words announce and the page shows elsewhere, as DHL writes them and other carriers copy them: the destination
// post's tracker in brackets, and the delivering partner's, which its feed gives in a field of its own.
const DHL_TRACKER = /\s*\(homepage \/ online shipment tracking:[^()]*\)/gi;
const ANNOUNCED = /(?<=\S)\s+You can check the delivery status here:\s*$/i;

/**
 * A carrier's words without HTML: entities read once, the tags that dress text taken out and a break read as a space.
 * Anything else in angle brackets is the carrier's own ("<Route Diversion>", or a country as "<BR>"), and so is an "&"
 * that opens no entity. A link the words only announce goes with its announcement.
 */
export function plainWords(text: string): string {
  let words = text;
  if (/[<&]/.test(text)) {
    const decoded = text.replace(ENTITY, character);
    const read = decoded.replace(TAG, (tag, closing: string, name: string, breaking?: string, attributes?: string, closed?: string) =>
      (closing || attributes || closed || name === name.toLowerCase() || new RegExp(`</${name}\\s*>`, 'i').test(decoded) ? breaking ? ' ' : '' : tag))
      .replace(CUT_LINK, '');
    // A pickup point's lines stay lines.
    if (read !== text) words = read.replace(/[^\S\n]+/g, ' ').trim();
  }
  return words.replace(DHL_TRACKER, '').replace(ANNOUNCED, '');
}

const RESULT_WORDS = ['last_status_text', 'sender_name', 'receiver_name', 'receiver_address', 'signed_by', 'pickup_point', 'service_name'];
const SCAN_WORDS = ['description', 'original_description', 'location'];

function read<T extends object>(value: T, fields: readonly string[]): T {
  let changed: Record<string, unknown> | undefined;
  for (const field of fields) {
    const text = (value as Record<string, unknown>)[field];
    if (typeof text !== 'string') continue;
    const words = plainWords(text);
    if (words !== text) (changed ??= {})[field] = words;
  }
  return changed ? { ...value, ...changed } : value;
}

/** An answer whose words, and its scans', are plain text. */
export function withPlainWords<T extends object>(result: T): T {
  const answer = read(result, RESULT_WORDS) as T & { events?: unknown; planned_events?: unknown };
  const scans = (list: unknown) => Array.isArray(list) ? list.map((scan: unknown) => (isRecord(scan) ? read(scan, SCAN_WORDS) : scan)) : list;
  return { ...answer, ...(answer.events ? { events: scans(answer.events) } : {}),
    ...(answer.planned_events ? { planned_events: scans(answer.planned_events) } : {}) };
}
