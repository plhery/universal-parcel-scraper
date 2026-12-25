import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/index.js';
import { qingeStage, statusMap } from './status.js';

export const PROVIDER = 'Qinge Logistics';
export const CARRIER = 'qingewuliu';
// The query page is seven kilobytes, most of it the template.
export const QINGE_MAX_BYTES = 256 * 1024;
/** The firm runs between Chengdu and Garzê, on China's clock. */
export const QINGE_ZONE = 'Asia/Shanghai';

// Letters and digits with a digit: eleven digits on the sample.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,30}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// The form's hidden fields the page posts back with the number.
const HIDDEN = /<input\b[^>]*\btype="hidden"[^>]*>/giu;
const ATTRIBUTE = (name: string) => new RegExp(`\\b${name}="([^"]*)"`, 'u');
// The number box, which keeps the number the page answered for.
const NUMBER_BOX = /<input\b[^>]*\bname="danhao"[^>]*>/u;
// The history grid and its rows: a time and a wording in spans the grid numbers.
const GRID = /<table\b[^>]*\bid="grdnian"[^>]*>([\s\S]*?)<\/table>/gu;
const ROW = /<span id="grdnian_ctl(\d+)_time">([^<]{0,40})<\/span>[\s\S]*?<span id="grdnian_ctl\1_zt">([\s\S]{0,2000}?)<\/span>/gu;
const HEADING = /<tr\b[^>]*\bclass="bluebg"[^>]*>\s*<td>时间<\/td>\s*<td>地点和跟踪进度<\/td>/u;
// The picture the page shows in place of a grid: 没有任何信息… (no information at all).
const NO_INFORMATION = /<img\b[^>]*\bsrc="images\/myxx\.png"[^>]*\bid="tishi"/u;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
// The signer a row names, and the courtesy line after it.
const SIGNER = /\s*签收人[:：][^，,。\s]{0,20}[，,]?/u;
const COURTESY = /感谢您对本物流的信任[^。]*$/u;
// A row's station: 【海霸王】网点已接件, 已到【龙泉驿】分拨中心. 已运往【…】 names where it goes instead.
const STATION = /^(?:已到)?【([^】]{1,40})】/u;
const DROPPED = /(?<!\d)1[3-9]\d{9}(?!\d)|(?<!\d)0\d{2,3}-?\d{7,8}(?!\d)/u;
// The label a phone number follows, which goes with it.
const PHONE_LABEL = /[\s,，;；]*(?:联系|查询|咨询)?(?:电话|手机|方式)[:：]?\s*$/u;
const MAX_ROWS = 300;

/** A Qinge waybill number, without spaces or hyphens. */
export function normalizeQingeNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Qinge Logistics waybill numbers are 5 to 30 letters and digits');
  return number;
}

/** A blocked or changed query page: a bot check is a challenge, anything else a changed page. */
function unreadable(body: string, message: string): never {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  throw new SchemaError(PROVIDER, message);
}

/**
 * The form's hidden fields from the query page: the ASP.NET view state the page posts back, and
 * whatever else it carries beside it. A page without the view state is a changed or blocked page.
 */
export function qingeFormFields(body: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [input] of body.matchAll(HIDDEN)) {
    const name = ATTRIBUTE('name').exec(input)?.[1];
    if (name?.startsWith('__')) fields[name] = ATTRIBUTE('value').exec(input)?.[1] ?? '';
  }
  if (!fields.__VIEWSTATE) unreadable(body, `${PROVIDER} returned a query page without its form`);
  return fields;
}

/** A row's wall clock to the second; a time the calendar has not is a changed page. */
function wallClock(value: string): string {
  const match = CLOCK.exec(textFromHtml(value, 40));
  const local = match ? `${match[1]}T${match[2]}` : '';
  // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
  const parsed = local ? isoTime(local, 'UTC') : null;
  if (!parsed || parsed.iso.slice(0, 19) !== local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
  return local;
}

/** A row's wording without the signer it names, the courtesy line or anything after a phone number. */
export function qingeWording(value: string): string {
  const text = textFromHtml(value, 2000).replace(SIGNER, ' ').replace(COURTESY, '');
  const phone = DROPPED.exec(text);
  return clean(phone ? text.slice(0, phone.index).replace(PHONE_LABEL, '') : text, 300).replace(/[\s,，;；:：。]+$/u, '');
}

/**
 * The query page's answer to `POST /wl_ydcx.aspx`. Its number box keeps the number the page
 * answered for, which must be the number asked. A grid (`grdnian`) headed 时间 and 地点和跟踪进度
 * lists the history newest first; the picture 没有任何信息… in its place is the page's answer for a
 * number it holds nothing under. Anything else is a changed or blocked page.
 */
export function parseQinge(body: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeQingeNumber(raw);
  const box = NUMBER_BOX.exec(body)?.[0];
  if (!box) unreadable(body, `${PROVIDER} returned a page without its query form`);
  if (normalizeTrackingNumber(ATTRIBUTE('value').exec(box)?.[1] ?? '') !== number) {
    throw new SchemaError(PROVIDER, `${PROVIDER} did not answer for the parcel asked`);
  }
  const grids = [...body.matchAll(GRID)];
  if (grids.length === 0) {
    if (NO_INFORMATION.test(body)) throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without a history`);
  }
  const grid = grids[0]![1]!;
  if (grids.length !== 1 || !HEADING.test(grid)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const rows = [...grid.matchAll(ROW)];
  if (rows.length > MAX_ROWS || rows.length !== (grid.match(/<tr\b/gu)?.length ?? 0) - 1) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  // A row's whole sentence, which names the signer.
  const sentences = new Map<CarrierEvent, string>();
  for (const [, , clock, text] of rows) {
    const local = wallClock(clock!);
    const description = qingeWording(text!);
    if (!description) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const location = clean(STATION.exec(description)?.[1] ?? '', 80);
    const time = isoTime(local, QINGE_ZONE);
    const staged = qingeStage(description);
    const event: CarrierEvent = {
      ...(time && time.timestamp <= readAt + CLOCK_SKEW_MS ? { time: time.iso, time_zone: QINGE_ZONE, time_zone_basis: 'carrier' } : {}),
      local_time: local, ...(location ? { location } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    events.push(event);
    sentences.set(event, textFromHtml(text!, 2000));
  }
  // The grid lists the newest first; rows at one clock keep its order.
  events.sort((left, right) => (left.local_time! < right.local_time! ? 1 : left.local_time! > right.local_time! ? -1 : 0));
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the waybill without a row`, { reason: 'listed' });
  const latest = events[0]!;
  const staged = leadingScan(events, statusMap);
  const stage = staged?.stage as Stage | undefined;
  const { signed_by: signer } = relayedFields(events, stage, (event) => sentences.get(event));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(signer ? { signed_by: signer } : {}),
    events,
  };
}
