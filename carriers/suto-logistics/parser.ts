/**
 * Suto's query page, `www.sut56.com/service-query?no=…`, draws a waybill's rows on the server: its
 * form echoes the number asked in its `no` field, then each row is a `<ul>` of a wall clock and a
 * sentence, newest first. For a number it does not know it writes 未查到信息 ("no information found")
 * instead of the rows.
 *
 * The reader keeps each row's clock, its sentence and the branch or hub the sentence names first. It
 * takes the signatory, and any clause that names a courier or a phone, out of the sentence; the
 * signatory is a field.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { statusMap, sutoStage } from './status.js';

export const PROVIDER = 'Suto Logistics';
export const SUTO_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// Thirteen digits on its waybills, seventeen on a piece of one; the page takes any code.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const NOT_FOUND = '未查到信息';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const FORM = /<form\b[^>]*class="fBox"[^>]*>([\s\S]{0,2000}?)<\/form>/i;
const ECHO = /<input\b[^>]*\bname="no"[^>]*\bvalue="([^"]{0,200})"/i;
const ROW = /<ul>\s*<li>([^<]{0,60})<\/li>\s*<li>([^<]{0,2000})<\/li>\s*<\/ul>/gi;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)$/;
// A clause that names or reaches a person: a signatory, a courier, a phone.
const CONTACT = /签收人|代收人|收件人|收货人|快递员|派件员|派送员|配送员|业务员|司机|电话|手机|联系|致电|(?<!\d)\d{7,}/u;
const PLACE = /【([^【】]{1,60})】/u;

/** A Suto waybill, without spaces or hyphens. */
export function normalizeSutoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are 6 to 30 letters and digits`);
  return number;
}

/** A row's sentence without the clauses that name a person or a phone. */
export function sutoWording(value: string): string {
  const kept: string[] = [];
  // A comma inside a bracketed place ends no clause.
  for (const clause of value.split(/(?<=[，,；;。！!])(?![^【】]*】)/u)) {
    const words = clause.trim();
    if (words && !CONTACT.test(words)) kept.push(words);
  }
  return clean(kept.join(''), 300).replace(/^[\s,，;；:：。]+|[\s,，;；:：。]+$/gu, '');
}

/** The scan a sentence stands for, from its words outside the brackets. */
function codeOf(description: string): string | undefined {
  return /已揽收|派件中|已签收|到达|离开/u.exec(description.replace(/【[^】]*】/gu, ''))?.[0];
}

/** The waybill's rows, newest first. */
export function parseSutoPage(html: string, raw: string): CarrierResult {
  const number = normalizeSutoNumber(raw);
  const form = FORM.exec(html);
  if (!form) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its query form`);
  }
  const echoed = ECHO.exec(form[1]!)?.[1];
  if (echoed === undefined || normalizeTrackingNumber(textFromHtml(echoed, 200)) !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another waybill`);
  }
  // What the page draws after its form, up to the end of its section.
  const after = html.slice(form.index + form[0].length);
  const answer = after.slice(0, Math.max(0, after.search(/<\/section>/i)) || after.length);
  const rows = [...answer.matchAll(ROW)];
  if (!rows.length) {
    if (answer.includes(NOT_FOUND)) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without rows or its not-found notice`);
  }
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many rows`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const sentences = new Map<CarrierEvent, string>();
  for (const [, stamp, sentence] of rows) {
    const clock = CLOCK.exec(textFromHtml(stamp, 40));
    const date = clock && calendarDay(+clock[1]!, +clock[2]!, +clock[3]!);
    if (!clock || !date) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const words = textFromHtml(sentence, 2000);
    const description = sutoWording(words);
    if (!description) continue;
    const code = codeOf(description);
    const staged = sutoStage(code, description);
    const location = PLACE.exec(description)?.[1]?.trim();
    const event: CarrierEvent = { local_time: `${date}T${clock[4]}`, description,
      ...(code ? { provider_code: code } : {}), ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    const key = JSON.stringify(event);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
    sentences.set(event, words);
  }
  if (!events.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned rows without wording`);

  // The page draws the rows newest first; rows on one clock keep its order.
  const position = new Map(events.map((event, index) => [event, index]));
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!) || position.get(a)! - position.get(b)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    ...(latest.provider_code ? { provider_code: latest.provider_code } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    events,
  };
}
