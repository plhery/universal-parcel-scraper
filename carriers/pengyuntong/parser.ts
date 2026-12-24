/**
 * The guest waybill query of the 3PL platform Puhuasoft (普华软件) hosts at 3pl.56news.cn, on which Pengyuntong
 * runs its waybills under its client id. The search page takes the client id and the number and, when the client
 * holds a waybill under it, frames the waybill's detail page by the waybill's id (`pguid`); the detail page
 * renders the number and the rows. Both readers here are pure.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError,
} from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/index.js';
import { xsbWording } from '../xsb56/parser.js';
import { pengyuntongStage, statusMap } from './status.js';

export const PROVIDER = 'Pengyuntong Freight';
export const CARRIER = 'pengyuntong';
/** The platform's host, plain HTTP only. */
export const PLATFORM = 'http://3pl.56news.cn/';
/** Pengyuntong's client id on the platform, as its site's query box sends it. */
export const CLIENT_ID = '342';
/** The clock of the firm's branches, all in China. */
export const PENGYUNTONG_ZONE = 'Asia/Shanghai';
// The search page is some sixteen kilobytes and the detail page some twenty-five.
export const PENGYUNTONG_MAX_BYTES = 512 * 1024;

// Letters and digits with a digit: the firm's waybills seen are seven digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,30}$/;
// The search page's message line, and its words for a number the client holds no waybill under.
const MESSAGE = /<span id="lblMessage">([\s\S]{0,400}?)<\/span>/;
const NOT_FOUND = /^该运单号无数据[!！]?$/u;
// The frame the search page opens on a waybill found: its detail page by the waybill's id and the client id.
const FRAME = /<iframe\b[^>]*\bid="IFream_i"[^>]*\bsrc="([^"]*)"/;
const DETAIL_SOURCE = /^kf-Equery\/Trackdetail\.aspx\?pguid=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})&(?:amp;)?id=(\d+)$/i;
// The number the detail page answers about, over its rows.
const ECHO = /<span id="Lb_DID"[^>]*>([^<]{0,80})<\/span>/g;
// The rows' table: after its header's last column, 跟踪情况, up to the table's end.
const ROWS_START = '跟踪情况</div>';
const ROW = /<tr>([\s\S]*?)<\/tr>/g;
const CELL = /<td\b[^>]*>([\s\S]*?)<\/td>/g;
const DATE = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/;
const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const MAX_ROWS = 300;
// Bot checks a CDN or a cloud firewall could put in place of a page.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** A Pengyuntong waybill number, without spaces or hyphens. */
export function normalizePengyuntongNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Pengyuntong numbers are four to thirty letters and digits');
  return number;
}

/** The search page for one number, as the firm's query box opens it. */
export function pengyuntongSearchUrl(number: string): string {
  return `${PLATFORM}search_result.aspx?${new URLSearchParams({ id: CLIENT_ID, values: number })}`;
}

/** The detail page of one waybill found, by its id on the platform. */
export function pengyuntongDetailUrl(waybillId: string): string {
  return `${PLATFORM}kf-Equery/Trackdetail.aspx?${new URLSearchParams({ pguid: waybillId, id: CLIENT_ID })}`;
}

/**
 * The waybill's id from the search page. Its message 该运单号无数据！ is the answer for a number the client holds
 * no waybill under; another message refuses the lookup. A page with neither the message nor a frame on the
 * client's detail page is a changed page, or a challenge when it is a bot check.
 */
export function parsePengyuntongSearch(html: string): string {
  const message = MESSAGE.exec(html);
  const said = message ? textFromHtml(message[1], 200) : '';
  if (NOT_FOUND.test(said)) throw new NotFoundError(PROVIDER, 'Pengyuntong has no waybill under this number');
  if (said) throw new IndeterminateError(PROVIDER, 'Pengyuntong did not complete the lookup');
  const source = FRAME.exec(html)?.[1];
  const detail = source ? DETAIL_SOURCE.exec(source) : null;
  if (!message || !detail) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Pengyuntong answered with a browser check');
    return invalid('Pengyuntong returned a search page without its result');
  }
  if (detail[2] !== CLIENT_ID) return invalid('Pengyuntong framed another client\'s waybill');
  return detail[1]!.toLowerCase();
}

/** One field under the rows, by its id; empty when nothing in it can be read. */
function field(html: string, id: string, max: number): string {
  const text = textFromHtml(new RegExp(`<span id="${id}"[^>]*>([^<]{0,400})</span>`).exec(html)?.[1] ?? '', max);
  return /\p{L}/u.test(text) ? text : '';
}

/** A row's wall clock from its date and time cells; a time the calendar has not is a changed reply. */
function wallClock(date: string, time: string): string {
  const day = DATE.exec(date);
  const clock = TIME.exec(time);
  const two = (part: string | undefined) => (part ?? '00').padStart(2, '0');
  const local = day && clock ? `${day[1]}-${two(day[2])}-${two(day[3])}T${two(clock[1])}:${clock[2]}:${two(clock[3])}` : '';
  // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
  const parsed = local ? isoTime(local, 'UTC') : null;
  if (!parsed || parsed.iso.slice(0, 19) !== local) return invalid('Pengyuntong returned an invalid scan time');
  return local;
}

/**
 * A waybill's history from its detail page: the number over the rows, which must be the number asked, then a
 * row per scan, oldest first, of a date, a time, the waybill's state, a hidden expected arrival and a remark. Each
 * row keeps its wall clock in `local_time`, dated on China's clock with `carrier` as the basis; a clock that would
 * date a row after the read keeps its wall clock alone. Under the rows, 目的地址 is where the waybill goes and
 * 签收人信息 who signed for it; its other consignment details and the destination branch's contacts are not read.
 */
export function parsePengyuntong(html: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizePengyuntongNumber(raw);
  const echoes = [...html.matchAll(ECHO)].map((match) => normalizeTrackingNumber(clean(match[1], 80)));
  const start = html.indexOf(ROWS_START);
  if (echoes.length !== 1 || start < 0) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Pengyuntong answered with a browser check');
    return invalid('Pengyuntong returned a detail page without its rows');
  }
  if (echoes[0] !== number) return invalid('Pengyuntong did not answer for the parcel asked');
  const end = html.indexOf('</table>', start);
  if (end < 0) return invalid('Pengyuntong returned a detail page without its rows');
  const region = html.slice(start + ROWS_START.length, end);
  const rows = [...region.matchAll(ROW)];
  // Past the header's closing tags, everything must be a row the pattern reads, or the table has changed.
  if (region.replace(ROW, '').replace(/<\/(?:td|tr)>/g, '').trim()) return invalid('Pengyuntong returned a changed tracking table');
  if (rows.length > MAX_ROWS) return invalid('Pengyuntong returned an oversized history');
  const seen = new Set<string>();
  const scans: { local: string; index: number; event: CarrierEvent }[] = [];
  for (const [index, [, row]] of rows.entries()) {
    const cells = [...row!.matchAll(CELL)].map((cell) => textFromHtml(cell[1], 2000));
    if (cells.length !== 5) return invalid('Pengyuntong returned an invalid row');
    const [date, time, state, , remark] = cells as [string, string, string, string, string];
    const local = wallClock(date, time);
    const { description, location } = xsbWording([state, remark].filter(Boolean).join('，'));
    if (!description) continue;
    const key = JSON.stringify([local, location, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const at = isoTime(local, PENGYUNTONG_ZONE);
    const staged = pengyuntongStage(description);
    scans.push({ local, index, event: {
      ...(at && at.timestamp <= readAt + CLOCK_SKEW_MS ? { time: at.iso, time_zone: PENGYUNTONG_ZONE, time_zone_basis: 'carrier' } : {}),
      local_time: local, ...(location ? { location } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  if (!scans.length) throw new NoHistoryError(PROVIDER, 'Pengyuntong lists the waybill without a row', { reason: 'listed' });
  const events = scans.sort((a, b) => (a.local < b.local ? 1 : a.local > b.local ? -1 : b.index - a.index)).map(({ event }) => event);
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  const destination = field(html, 'Lb_pEndAdd', 200);
  const signer = stage === 'delivered' ? field(html, 'Label1', 80) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(destination ? { receiver_address: destination } : {}),
    ...(signer ? { signed_by: signer } : {}),
    events,
  };
}
