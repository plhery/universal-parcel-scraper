import { normalizeTrackingNumber } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError,
} from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/index.js';
import { lqfastWording } from '../anjiexin56/lqfast.js';
import { gdklStage, statusMap } from './status.js';

export const PROVIDER = 'Kuailong Logistics';
export const CARRIER = 'gdkl';
// The public sample's reply is a few hundred bytes.
export const GDKL_MAX_BYTES = 256 * 1024;
/** The clock of the firm's branches, all in China. */
export const GDKL_ZONE = 'Asia/Shanghai';

// Letters and digits with a digit, as the query field takes a waybill number.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,30}$/;
// The number the reply answers about: <strong>单号:</strong><span style="color:#09F">1000001</span>.
const ECHO = /<strong>单号:<\/strong>\s*<span[^>]*>([^<]{0,80})<\/span>/g;
// The list of rows under it.
const LIST = /<ul class="kd100ul">([\s\S]*?)<\/ul>/;
const ROW = /<li>([\s\S]{0,2000}?)<\/li>/g;
// A row: the wall clock, the wording, then " - " and the place, which may be empty.
const LINE = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}(?::\d{2})?) ([\s\S]+)$/;
// The reply for a number the firm holds no waybill under.
const NOT_FOUND = /^<h3[^>]*>\s*运单号不存在\s*<\/h3>$/;
const MAX_ROWS = 300;
// Bot checks a CDN or a cloud firewall could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|SamWAF|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝|您的访问被阻止)/i;

/** A Kuailong waybill number, without spaces or hyphens. */
export function normalizeGdklNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Kuailong Logistics numbers are five to thirty letters and digits');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** A row's wall clock to the second; a time the calendar has not is a changed reply. */
function wallClock(day: string, clock: string): string {
  const local = `${day}T${clock.length === 5 ? `${clock}:00` : clock}`;
  // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
  const parsed = isoTime(local, 'UTC');
  if (!parsed || parsed.iso.slice(0, 19) !== local) return invalid('Kuailong Logistics returned an invalid scan time');
  return local;
}

/**
 * A row's wording and place: the text after the clock is the wording, then " - " and the place. The
 * wording loses whoever signed, a driver, a plate and any phone number, as the platform reader does.
 */
export function gdklWording(text: string): { description: string; location?: string } {
  const split = text.lastIndexOf(' - ');
  const worded = split < 0 ? text.replace(/\s+-$/u, '') : text.slice(0, split);
  const place = split < 0 ? '' : clean(text.slice(split + 3), 80);
  const { description, location } = lqfastWording(worded);
  const at = place || location || '';
  return { description, ...(at ? { location: at } : {}) };
}

/**
 * Reads the site's query reply for one number: the number it answers about, then a list of rows,
 * newest first, each a wall clock, the wording and the place after " - ". A number the firm holds no
 * waybill under gets 运单号不存在 alone. An empty reply is the page's 查询失败: the lookup failed, not
 * the number.
 */
export function parseGdkl(html: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeGdklNumber(raw);
  const body = html.trim();
  if (!body) throw new IndeterminateError(PROVIDER, 'Kuailong Logistics returned an empty reply');
  if (NOT_FOUND.test(body)) throw new NotFoundError(PROVIDER, 'Kuailong Logistics has no waybill under this number');
  const echoes = [...body.matchAll(ECHO)].map((match) => normalizeTrackingNumber(clean(match[1], 80)));
  if (echoes.length !== 1) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Kuailong Logistics answered with a verification page');
    return invalid('Kuailong Logistics returned a reply without its tracking result');
  }
  if (echoes[0] !== number) throw new IndeterminateError(PROVIDER, 'Kuailong Logistics answered about another number');
  const list = LIST.exec(body)?.[1];
  if (list === undefined) return invalid('Kuailong Logistics returned a reply without its list of rows');
  const rows = [...list.matchAll(ROW)];
  if (rows.length > MAX_ROWS) return invalid('Kuailong Logistics returned an oversized history');
  // Every <li> must be a row the pattern reads, or the list has changed.
  if ((list.match(/<li[\s>]/g) ?? []).length !== rows.length) return invalid('Kuailong Logistics returned a changed list of rows');
  // A record with no row yet holds nothing to show.
  if (!rows.length) return invalid('Kuailong Logistics returned a waybill without rows');
  const seen = new Set<string>();
  const scans: { local: string; index: number; event: CarrierEvent }[] = [];
  const sentences = new Map<CarrierEvent, string>();
  for (const [index, [, cell]] of rows.entries()) {
    const line = LINE.exec(textFromHtml(cell, 2000));
    if (!line) return invalid('Kuailong Logistics returned a row without a readable time');
    const local = wallClock(line[1]!, line[2]!);
    const { description, location } = gdklWording(line[3]!);
    if (!description) continue;
    const key = JSON.stringify([local, location, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const time = isoTime(local, GDKL_ZONE);
    const staged = gdklStage(description);
    const event: CarrierEvent = {
      ...(time && time.timestamp <= readAt + CLOCK_SKEW_MS ? { time: time.iso, time_zone: GDKL_ZONE, time_zone_basis: 'carrier' } : {}),
      local_time: local, ...(location ? { location } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    sentences.set(event, line[3]!);
    scans.push({ local, index, event });
  }
  if (!scans.length) return invalid('Kuailong Logistics returned a list without a scan');
  // Newest first; rows at one clock keep the reply's order.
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
