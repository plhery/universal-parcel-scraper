import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { chengyangexText } from '../chengyangex/parser.js';
import { statusMap, szxpwlStage } from './status.js';

export const PROVIDER = 'Xingpeng Logistics';
export const CARRIER = 'szxpwl';
/** The clock of the firm, which works from Shenzhen. */
export const SZXPWL_ZONE = 'Asia/Shanghai';
// The public sample's reply is under a kilobyte.
export const SZXPWL_MAX_BYTES = 256 * 1024;

// Letters and digits with a digit; the example is six digits, and the form takes up to forty characters.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,30}$/;
const MAX_ROWS = 300;
// A row as the reader keeps it: the wall clock, a space (an ideographic one in the reply) and the wording.
const ROW = /^(\d{4})-(\d{1,2})-(\d{1,2}) (\d{1,2}):(\d{2})(?::(\d{2}))? (.*)$/su;
// The place an arrival row names, 货物到达【深圳机场分部】 or 货物到达北京: the one row whose place is where the goods are.
const ARRIVED = /^货物到达(?:【([^【】]{1,40})】|([^\s【】，,；;。]{1,40}))$/u;
// The service's own words for a number it holds no waybill under.
const UNKNOWN = '单号不存在';
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|安全威胁|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;

/** A Xingpeng Logistics waybill number, without spaces or hyphens. */
export function normalizeSzxpwlNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Xingpeng Logistics waybill numbers are five to thirty letters and digits');
  return number;
}

/** The reply's JSON. A bot check in its place is a challenge, anything else a changed reply. */
export function szxpwlJson(body: string): unknown {
  try {
    return JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Xingpeng Logistics answered with a browser check', { cause });
    throw new SchemaError(PROVIDER, 'Xingpeng Logistics returned a reply that is not JSON', { cause });
  }
}

const pad = (digits: string | undefined) => (digits ?? '0').padStart(2, '0');

/** A row's wall clock and wording; a time the calendar has not is a changed reply. */
function rowOf(text: string): { local: string; wording: string } {
  const match = ROW.exec(text);
  const local = match ? `${match[1]}-${pad(match[2])}-${pad(match[3])}T${pad(match[4])}:${match[5]}:${pad(match[6])}` : '';
  // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
  const parsed = local ? isoTime(local, 'UTC') : null;
  if (!match || !parsed || parsed.iso.slice(0, 19) !== local) throw new SchemaError(PROVIDER, 'Xingpeng Logistics returned an invalid row');
  return { local, wording: match[7]! };
}

/** A row's wording without a clause that names a courier, a signer or a phone. */
export function szxpwlWording(wording: string): string {
  return chengyangexText(wording);
}

/**
 * Reads the service's reply for one number, `{code, message}`. Code 200 carries the rows in `message`
 * as an HTML fragment, one `<br>`-ended line each, a wall clock then the wording, newest first. Code 201
 * with 单号不存在 is the answer for a number the firm holds no waybill under; any other refusal settles
 * nothing. The reply does not repeat the number. An arrival row's place is the row's location; the place a
 * loading row names is the next hub, so it stays in the wording alone.
 */
export function parseSzxpwl(payload: unknown, raw: string, readAt = Date.now()): CarrierResult {
  normalizeSzxpwlNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number' || typeof payload.message !== 'string') {
    throw new SchemaError(PROVIDER, 'Xingpeng Logistics returned an invalid reply');
  }
  if (payload.code !== 200) {
    const message = clean(payload.message, 120);
    if (payload.code === 201 && message.includes(UNKNOWN)) throw new NotFoundError(PROVIDER, 'Xingpeng Logistics has no waybill under this number');
    throw new IndeterminateError(PROVIDER, `Xingpeng Logistics refused the lookup${message ? `: ${message}` : ''}`);
  }
  const lines = payload.message.slice(0, 200_000).split(/<br\s*\/?>/iu).map((line) => textFromHtml(line, 2000)).filter(Boolean);
  if (lines.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Xingpeng Logistics returned an oversized history');
  const seen = new Set<string>();
  const scans: { local: string; index: number; event: CarrierEvent }[] = [];
  const sentences = new Map<CarrierEvent, string>();
  for (const [index, line] of lines.entries()) {
    const { local, wording } = rowOf(line);
    const description = szxpwlWording(wording);
    if (!description) continue;
    const arrived = ARRIVED.exec(description);
    const location = arrived ? clean(arrived[1] ?? arrived[2], 80) : '';
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const time = isoTime(local, SZXPWL_ZONE);
    const staged = szxpwlStage(description);
    const event: CarrierEvent = {
      ...(time && time.timestamp <= readAt + CLOCK_SKEW_MS ? { time: time.iso, time_zone: SZXPWL_ZONE, time_zone_basis: 'carrier' } : {}),
      local_time: local, ...(location ? { location } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    scans.push({ local, index, event });
    sentences.set(event, wording);
  }
  if (!scans.length) throw new NoHistoryError(PROVIDER, 'Xingpeng Logistics lists the waybill without a row', { reason: 'listed' });
  // Newest first; rows at one clock keep the reply's order, which lists the newest first.
  const events = scans.sort((a, b) => (a.local < b.local ? 1 : a.local > b.local ? -1 : a.index - b.index)).map(({ event }) => event);
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    events,
  };
}
