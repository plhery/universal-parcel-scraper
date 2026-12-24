/**
 * OCK's tracker at ock56.com, which runs FIRST LINE's tracker software (../first-line/trackQuery.ts). Its lookup
 * answers `ok{FGF}` and a block per number asked: the number as asked (查询单号), OCK's own system number (系统单号) and
 * a table of rows, each a time, the wording and a place, newest first by their wall clocks. A number it does not hold
 * answers `error{FGF}Number does not exist.` A lookup without the session's cookies or with a spent signature answers
 * 验签失败！ alone, and one without the tracking page as its referrer 非法提交！, neither about the number. Rows in
 * China, and the warehouse's rows without a place before the parcel leaves it, are dated on Beijing's clock; the
 * others keep their wall clock, which is the clock of their place. The system number is not read.
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/text.js';
import type { TrackQuerySite } from '../first-line/trackQuery.js';
import { ockStage, statusMap } from './status.js';

export const PROVIDER = 'OCK';
// A long history is a few kilobytes; the tracking page is about ten.
export const OCK_MAX_BYTES = 256 * 1024;
// The tracker takes what is typed; taken here as one number of 6 to 40 letters and digits with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// The lookup's address, as the tracking page's script holds it, signed for the page's session.
const LOOKUP = /query\.php\?meter=track_query&signature=[a-z0-9]{16,64}&timestamp=\d{9,12}&sign=[A-Za-z0-9_-]{16,1024}(?=['&])/;
// Bot checks a CDN or firewall could put in place of the page or the reply.
const CHALLENGE = /acw_sc__v2|aliyun_waf|_____tmd_____|<title>\s*(?:Just a moment|Attention Required|Access Denied|滑动验证|验证码)|_cf_chl_opt|cf-turnstile|g-recaptcha|hcaptcha/i;
// The answers to a lookup without the session's cookies or with a spent signature (验签失败), and to one without the
// tracking page as its referrer (非法提交).
const SESSION_REFUSED = /^(?:验签失败|非法提交)[！!]?$/;
const NOT_FOUND = /^Number does not exist\.?$/i;
// "2026-03-02 05:40:00", the wall clock of the row's place.
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?::(\d{2}))?$/;
// Beijing's clock, on which OCK dates its rows in China.
const CHINA_ZONE = 'Asia/Shanghai';
// A place in China or Hong Kong: written in Chinese, or a city of the line's Chinese leg.
const CHINA_PLACE = /^(?:shen\s*zhen|guang\s*zhou|dong\s*guan|hong\s*kong|china|cn|hk)(?![a-z])/i;
// What the line files in Shenzhen about the flight to come, under the airport the parcel is bound for: Yanwen's copies
// of these rows state Beijing's offset at the same digits.
const FILED_AHEAD = /^(?:begin cleance|customs clearance started|estimated time of arrival.*)$/i;
// The customs row of the line to Canada at Kennedy comes in UTC: Yanwen's and 4PX's copies state it so,
// and Mississauga's row of it is five hours earlier by its digits.
const CUSTOMS_CLEARED = /^customs clearance completed$/i;
const CUSTOMS_IN_UTC = /^kennedy,? ca$/i;
const MAX_BLOCKS = 10;
const MAX_ROWS = 300;

/** OCK's tracker, and the cookies of the session it opens. */
export const OCK_SITE: TrackQuerySite = {
  provider: PROVIDER, origin: 'https://www.ock56.com', lookup: LOOKUP, cookies: ['PHPSESSID', 'guest-cookie'], challenge: CHALLENGE,
  maxBytes: OCK_MAX_BYTES,
};

/** A number OCK's tracker is asked for, in capitals and without spaces. */
export function normalizeOckNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'OCK numbers are 6 to 40 letters and digits');
  return number;
}

/**
 * A place as the tracker writes it, once: it often writes the whole place twice, a space apart
 * ("Sample Town,CA,US Sample Town,CA,US"), and its parts without a space after their commas.
 */
export function ockPlace(cell: string): string {
  const half = (cell.length - 1) / 2;
  const once = Number.isInteger(half) && half > 0 && cell[half] === ' ' && cell.slice(0, half) === cell.slice(half + 1) ? cell.slice(0, half) : cell;
  return once.replace(/\s*,\s*/g, ', ').replace(/^, |, $/g, '').trim();
}

const inChina = (place: string): boolean => /\p{Script=Han}/u.test(place) || CHINA_PLACE.test(place);

/** The one block of a reply that is for the number asked. */
function blockFor(html: string, number: string): string {
  const blocks = html.split('<div class="rows">').slice(1);
  if (!blocks.length || blocks.length > MAX_BLOCKS) throw new SchemaError(PROVIDER, 'OCK returned no shipment block');
  const matching = blocks.filter((block) => {
    const asked = /查询单号[：:]\s*<\/span>(.*?)<\/li>/s.exec(block)?.[1];
    return asked !== undefined && normalizeTrackingNumber(textFromHtml(asked, 64)) === number;
  });
  if (matching.length !== 1) throw new IndeterminateError(PROVIDER, 'OCK did not answer for the number once');
  return matching[0]!;
}

type Row = { local: string; description: string; location: string };

/** The block's rows, newest first, as the tracker lists them. Its page ends the table with `</body></table>`. */
function rowsOf(block: string): Row[] {
  const table = /<tbody[^>]*>(.*?)(?:<\/tbody>|<\/table>|$)/s.exec(block)?.[1];
  if (table === undefined) throw new SchemaError(PROVIDER, 'OCK returned a block without its table');
  const rows = [...table.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map((row) => row[1]!);
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'OCK returned an oversized history');
  return rows.map((row) => {
    const cells = [...row.matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((cell) => textFromHtml(cell[1], 500));
    if (cells.length !== 3) throw new SchemaError(PROVIDER, 'OCK returned a row of another layout');
    const clock = CLOCK.exec(cells[0]!);
    const local = clock ? `${clock[1]}T${clock[2]}:${clock[3] ?? '00'}` : '';
    // Luxon rolls 24:00:00 over to the next day; only a clock that reads back unchanged is kept.
    const read = DateTime.fromISO(local, { zone: 'UTC' });
    if (!clock || !read.isValid || read.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) throw new SchemaError(PROVIDER, 'OCK returned an invalid row time');
    return { local, description: cells[1]!, location: ockPlace(cells[2]!).slice(0, 200) };
  });
}

/**
 * A row's clock. Rows in China are on Beijing's clock, and so are the warehouse system's rows without a place before
 * the parcel is first placed outside China and what is filed ahead of a flight; the rest keep the wall clock of their
 * place, but for the customs row that comes in UTC.
 */
function clockOf(row: Row, beforeAbroad: boolean): Pick<CarrierEvent, 'time' | 'local_time'> {
  if (CUSTOMS_CLEARED.test(row.description) && CUSTOMS_IN_UTC.test(row.location)) return { time: `${row.local}Z` };
  if (!(row.location ? inChina(row.location) || FILED_AHEAD.test(row.description) : beforeAbroad)) return { local_time: row.local };
  return { time: firstOccurrence(DateTime.fromISO(row.local, { zone: CHINA_ZONE })).toISO({ suppressMilliseconds: true })! };
}

/** The reply of `query.php?meter=track_query`, the lookup OCK's tracking page makes, for one number. */
export function parseOck(body: string, raw: string): CarrierResult {
  const number = normalizeOckNumber(raw);
  const reply = body.trim();
  if (SESSION_REFUSED.test(reply)) throw new IndeterminateError(PROVIDER, 'OCK refused the lookup’s session', { reason: 'session_rejected' });
  const split = reply.indexOf('{FGF}');
  const kind = split < 0 ? '' : reply.slice(0, split).trim();
  const payload = reply.slice(split + 5);
  if (kind === 'error') {
    if (NOT_FOUND.test(textFromHtml(payload, 200))) throw new NotFoundError(PROVIDER, 'OCK has no parcel under this number');
    throw new IndeterminateError(PROVIDER, 'OCK did not complete the lookup');
  }
  if (kind !== 'ok') {
    if (CHALLENGE.test(reply.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'OCK answered with a browser check');
    throw new SchemaError(PROVIDER, 'OCK returned an unexpected reply');
  }
  const rows = rowsOf(blockFor(payload, number));

  // Oldest first, whether the parcel has been placed outside China yet.
  const abroad = new Array<boolean>(rows.length);
  for (let index = rows.length - 1, left = false; index >= 0; index--) {
    const { location } = rows[index]!;
    left ||= Boolean(location) && !inChina(location);
    abroad[index] = left;
  }
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  rows.forEach((row, index) => {
    const key = JSON.stringify([row.local, row.location, row.description]);
    if (!row.description || seen.has(key)) return;
    seen.add(key);
    const staged = ockStage(row.description);
    events.push({ ...clockOf(row, !abroad[index]), description: row.description, ...(row.location ? { location: row.location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  });
  if (!events.length) throw new NoHistoryError(PROVIDER, 'OCK has no rows for the number yet', { reason: 'listed' });

  const newest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}
