import { DateTime } from 'luxon';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/index.js';
import { alpha3Country } from '../../places/alpha3.js';
import { fandaguojiStage, statusMap } from './status.js';

export const PROVIDER = 'Fardar International';
export const CARRIER = 'fandaguoji';
// Digits only: ten or eleven on the samples.
const NUMBER = /^\d{8,14}$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const TABLE = /<table\b[^>]*>([\s\S]*?)<\/table>/giu;
const ROW = /<tr\b[^>]*>([\s\S]*?)<\/tr>/giu;
const CELL = /<td\b[^>]*>([\s\S]*?)<\/td>/giu;
// The tables' captions: "【<number>】Track Info" over the waybill, "【<number> 】Track Result" over its rows.
const CAPTION = /^【\s*(\d{1,30})\s*】\s*Track (Info|Result)\b/u;
const NO_WAYBILL = 'No Waybill Info';
const NO_ROWS = /^No Track Result[！!]?$/u;
// "2026/11/9 18:50:05": a wall clock without a zone, the hour unpadded.
const CLOCK = /^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2}):(\d{2})$/u;
const MAX_ROWS = 500;
// A forwarding row: the number of the carrier Fardar hands the parcel to.
const FORWARD = /^转单[:：]\s*([A-Z0-9]{6,40})$/u;
// The parcel's city, which a partner courier's relayed row opens with: "[深圳市]…".
const CITY = /^\[([^[\]]{1,30})\]/u;
// What reaches a person: a phone or the words that give one, a signer or a recipient.
const REACH = /电话|手机|致电|联系|电联|热线|客服|外呼|投诉|签收人|收件人|收货人|代收人|(?<!\d)(?:\+?86)?1[3-9]\d{9}(?!\d)/u;
// A bracket, which a relayed row uses for a courier's name and phone or a closing notice.
const BRACKET = /[（(][^（）()]{0,300}[）)]|【[^【】]{0,200}】/gu;
// A courier's closing words, which say nothing about the parcel.
const FILLER = /^(?:如有|如遇|感谢|期待|您的期待|您的体验|请您放心|我们)/u;
// A clause ends at a comma outside brackets, a sentence at a stop outside brackets.
const CLAUSE = /(?<=[，,；;])(?![^【】]*】)(?![^（）()]*[）)])/u;
const SENTENCE_END = /[。！](?![^【】]*】)(?![^（）()]*[）)])/u;
// The courier a parcel is handed to, named with a phone in brackets: "快件交给【<name>，联系电话：<phone>】".
const HANDED = /交给\s*【[^【】]*】/gu;
// A station's street address inside its bracket: "【<station>，地址：<address>】".
const ADDRESS = /[，,]\s*地址[:：][^【】]*(?=】)/gu;
// Who received the parcel, in a partner's English row: "DELIVERED:RECEIVED BY <name>".
const RECEIVED_BY = /\s*[:：-]?\s*\bRECEIVED BY\b([\s\S]*)$/iu;
// A phone or a document's number after the name, with whatever follows it.
const LONG_NUMBER = /[\s,;:/(+-]*\d(?:[\s.-]?\d){6,}[\s\S]*$/u;
// The recipient without a name.
const NOBODY = /^(?:the\s+)?(?:customer|consignee|receiver|recipient)$/iu;

/** A Fardar waybill, without spaces or hyphens. */
export function normalizeFandaguojiNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Fardar International waybills are 8 to 14 digits');
  return number;
}

/**
 * A row's wording without the people it names: who received the parcel, the
 * couriers and their phones a relayed row gives, a station's street address and
 * the courier's closing notices. A relayed row keeps its first sentence.
 */
export function fandaguojiText(value: string): string {
  const text = value.replace(RECEIVED_BY, '').replace(HANDED, '交给快递员').replace(ADDRESS, '')
    .replace(BRACKET, (whole) => (REACH.test(whole) ? '' : whole));
  return clean(firstWords(text).replace(/^[\s,，;；:：]+|[\s,，;；:：]+$/gu, ''), 300);
}

/** A text's first sentence, up to the first clause that reaches a person or only closes the courier's message. */
function firstWords(text: string): string {
  const end = text.search(SENTENCE_END);
  const kept: string[] = [];
  for (const clause of (end >= 0 ? text.slice(0, end) : text).split(CLAUSE)) {
    const words = clause.trim();
    if (REACH.test(words) || FILLER.test(words)) break;
    kept.push(words);
  }
  return kept.join('');
}

/** A row's wall clock, padded, to the second. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const local = match ? `${match[1]}-${match[2]!.padStart(2, '0')}-${match[3]!.padStart(2, '0')}T${match[4]!.padStart(2, '0')}:${match[5]}:${match[6]}` : '';
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00 over, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  }
  return local;
}

interface Table {
  readonly kind: 'Info' | 'Result';
  readonly number: string;
  readonly rows: readonly string[][];
}

/** The page's two tables for the number, by their captions; the form's own table has none. */
function tables(body: string): Table[] {
  const found: Table[] = [];
  for (const [, inner] of body.replace(/<!--[\s\S]*?-->/gu, '').matchAll(TABLE)) {
    const rows = [...inner!.matchAll(ROW)].map(([, row]) => [...row!.matchAll(CELL)].map(([, cell]) => textFromHtml(cell, 2000)));
    const caption = CAPTION.exec(rows[0]?.join(' ') ?? '');
    if (caption) found.push({ kind: caption[2] as Table['kind'], number: caption[1]!, rows: rows.slice(1) });
  }
  return found;
}

/**
 * Fardar's page for one waybill, `queryEn.aspx?TrackNum=`: a "Track Info" table
 * with the waybill's summary and a "Track Result" table with its rows, each a
 * wall clock without a zone, a station and a status. "No Waybill Info" with
 * "No Track Result！" is the answer for a waybill the tracker does not know.
 * Both tables must be for the whole number asked. The rows name who signed, the
 * courier of the round and the point that holds the parcel. The summary gives
 * the destination country; its origin, which can name the sender, is not read.
 */
export function parseFandaguoji(body: string, raw: string): CarrierResult {
  const number = normalizeFandaguojiNumber(raw);
  const found = tables(body);
  const info = found.filter((table) => table.kind === 'Info');
  const result = found.filter((table) => table.kind === 'Result');
  if (info.length !== 1 || result.length !== 1) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its tracking tables`);
  }
  if (info[0]!.number !== number || result[0]!.number !== number) throw new SchemaError(PROVIDER, `${PROVIDER} did not answer for the parcel asked`);
  // The header row, then the waybill's summary or the notice.
  const summary = info[0]!.rows.slice(1);
  const rows = result[0]!.rows.slice(1);
  const unknown = summary.length === 1 && summary[0]!.join('') === NO_WAYBILL;
  const empty = rows.length === 1 && rows[0]!.length === 1 && NO_ROWS.test(rows[0]![0]!);
  if (unknown && empty) throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
  if (unknown || summary.length !== 1 || summary[0]![0] !== number) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid waybill summary`);
  if (empty) throw new NoHistoryError(PROVIDER);
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);

  const seen = new Set<string>();
  const read: CarrierEvent[] = [];
  const sentences = new Map<CarrierEvent, string>();
  let onward = '';
  for (const cells of rows) {
    if (cells.length !== 3) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const [clock, station, status] = cells as [string, string, string];
    const local = wallClock(clock);
    const forward = FORWARD.exec(status);
    if (forward) onward = forward[1]!;
    const description = forward ? status : fandaguojiText(status);
    if (!description) continue;
    // A station code of digits alone names no place.
    const location = clean(/^\d+$/u.test(station) ? '' : station, 120) || (CITY.exec(description)?.[1] ?? '');
    // The tracker repeats a pick-up in two cases ("PICKED UP", "Picked up").
    const key = JSON.stringify([local, location, description.toUpperCase()]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = fandaguojiStage(description);
    const event: CarrierEvent = { local_time: local, ...(location ? { location } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    sentences.set(event, status);
    read.push(event);
  }
  if (!read.length) throw new NoHistoryError(PROVIDER);
  // Newest first: the tracker lists the oldest first; equal clocks keep that order reversed.
  const events = read.reverse().sort((left, right) => (left.local_time! < right.local_time! ? 1 : left.local_time! > right.local_time! ? -1 : 0));
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  const match = onward ? detectCarrierMatch(onward) : undefined;
  const receiver = stage === 'delivered'
    ? clean(RECEIVED_BY.exec(sentences.get(staged!) ?? '')?.[1]?.replace(/^[\s:：]+/u, '').replace(LONG_NUMBER, ''), 80) : '';
  // "CHN", "ID".
  const destination = summary[0]![2] ?? '';
  const country = countryCode(destination) ?? alpha3Country(destination);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(match?.confidence === 'high' && match.carrier !== 'unknown' && match.carrier !== CARRIER
      ? { delivery_carrier: match.carrier, delivery_tracking_number: onward } : {}),
    ...(country ? { destination_country: country } : {}),
    ...(receiver && !NOBODY.test(receiver) ? { signed_by: receiver } : {}),
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    events,
  };
}
