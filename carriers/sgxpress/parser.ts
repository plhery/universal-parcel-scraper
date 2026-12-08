/**
 * SGXpress's tracking page, `www.sgxpress.com/query/?logic_num=…`, draws a number's rows on the server:
 * it echoes the number after 追跡番号：, then lists the rows newest first, a clock in `<strong>` and a
 * sentence in `<p>` with a grey `<span>` that holds a warehouse or the number a domestic courier carries
 * the parcel under. It reads 未查詢到信息 for a number it does not know.
 *
 * Its own rows, at its Tokyo warehouse, on the line haul and through Chinese customs, state no zone:
 * the warehouse is in Tokyo and the line system writes Chinese, so they keep their wall clocks. The
 * Chinese courier's rows it relays after the clearance row are on China's clock.
 *
 * The reader keeps each row's place and sentence, less asides in parentheses, and the clauses that name
 * or reach a courier, give a phone, an address or an estimate, or court the recipient. It reads the
 * courier the parcel was handed to from the clearance row's number.
 */
import { DateTime } from 'luxon';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, firstOccurrence } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { sgxpressCode, sgxpressStage, statusMap } from './status.js';

export const PROVIDER = 'SGXpress';
export const SGXPRESS_MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
const CLOCK_SKEW_MS = 3_600_000;
const CHINA = 'Asia/Shanghai';
// Twelve digits on its public sample; the page takes any code.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const NOT_FOUND = /未查[詢询]到信息/u;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|<title>\s*(?:Attention Required|Access denied)/i;
const ECHO = /追跡番号：\s*([^<]{0,80}?)\s*<\/p>/u;
const ROW = /<div\b[^>]*class="timeline2-label"[^>]*>[\s\S]{0,400}?<strong>([^<]{0,40})<\/strong>[\s\S]{0,200}?<p\b[^>]*>([\s\S]{0,4000}?)(?:<span\b[^>]*>([^<]{0,200})<\/span>\s*)?<\/p>/gi;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)$/;
// Its own rows begin with their place in brackets, `【日本東京】` or `[日本-東京]`.
const PLACE = /^[【[]([^【】[\]]{1,30})[】\]]\s*/u;
// A clause that names or reaches a person, gives a phone or an address, or estimates an arrival.
const CONTACT = /电话|电联|手机|热线|投诉|联系|呼叫|应答|地址|负责人|交给|签收人|代收人|收件人|取件码|转运单号|预计|快递员|小哥|派件员|派送员|派送人|配送员|收派员|业务员|司机|(?<!\d)\d{5,}|\d{3}\*{2,}\d{2,}/u;
// A clause that only courts the recipient.
const COURTESY = /体验|倾听|改进|信任|支持|放心|稍等|期待|守护|不负|感谢|满意|评价|诉求|全力|解决/u;
const ONWARD = /转运单号\s*[:：]\s*([A-Z0-9]{8,30})/u;

/** An SGXpress number, without spaces or hyphens. */
export function normalizeSgxpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 30 letters and digits`);
  return number;
}

/**
 * A row's sentence without asides in parentheses and the clauses that name or reach a courier, give a
 * phone, an address or an estimate, begin with advice or court the recipient.
 */
export function sgxpressWording(value: string): string {
  let text = value;
  for (let pass = 0; pass < 4; pass += 1) text = text.replace(/[(（][^()（）]{0,300}[)）]/gu, '');
  const kept: string[] = [];
  // A comma inside brackets ends no clause.
  for (const clause of text.split(/(?<=[，,；;。！!])(?![^【】]*】)/u)) {
    const words = clause.trim();
    if (!words || /^[,，;；。！!]+$/u.test(words) || /^(?:如|请|可|也可|有事)/u.test(words) || CONTACT.test(words) || COURTESY.test(words)) continue;
    kept.push(words);
  }
  return clean(kept.join(''), 300).replace(/\s*【/gu, '【').replace(/】\s+/gu, '】').replace(/^[\s,，;；:：。！!、]+|[\s,，;；:：。！!、]+$/gu, '');
}

/** The courier a cleared parcel was handed to, by the number its clearance row gives. */
function handoffOf(note: string, number: string): { carrier: string; number: string } | null {
  const onward = ONWARD.exec(note)?.[1];
  if (!onward || onward === number) return null;
  const match = detectCarrierMatch(onward);
  return match.confidence === 'high' && match.carrier !== 'unknown' ? { carrier: match.carrier, number: onward } : null;
}

/** The number's rows, newest first. */
export function parseSgxpressReply(html: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeSgxpressNumber(raw);
  const echo = ECHO.exec(html);
  if (!echo) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without an answer`);
  }
  if (normalizeTrackingNumber(textFromHtml(echo[1]!, 80)) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const rows = [...html.slice(echo.index).matchAll(ROW)];
  if (!rows.length) {
    if (NOT_FOUND.test(textFromHtml(html.slice(echo.index, echo.index + 2_000), 2_000))) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a number without rows`);
  }
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many rows`);

  // The rows above the clearance row, which gives the domestic courier's number, are that courier's.
  const notes = rows.map(([, , , note]) => textFromHtml(note ?? '', 200));
  const cleared = notes.findIndex((note) => ONWARD.test(note));
  const handoff = cleared >= 0 ? handoffOf(notes[cleared]!, number) : null;
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  rows.forEach(([, stamp, body], index) => {
    const clock = CLOCK.exec(textFromHtml(stamp!, 40));
    const date = clock && calendarDay(+clock[1]!, +clock[2]!, +clock[3]!);
    if (!clock || !date) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const sentence = textFromHtml(body!, 4000);
    const placed = PLACE.exec(sentence);
    const note = notes[index]!;
    const place = placed ? clean(placed[1]!.replace(/-/gu, ''), 30) : !ONWARD.test(note) && note ? clean(note, 60) : undefined;
    const description = sgxpressWording(placed ? sentence.slice(placed[0].length) : sentence);
    if (!description) return;
    const code = sgxpressCode(description.replace(/【[^】]*】/gu, ''));
    const staged = sgxpressStage(code, description);
    const wall = `${date}T${clock[4]}`;
    const courier = cleared > 0 && index < cleared;
    const instant = courier ? firstOccurrence(DateTime.fromISO(wall, { zone: CHINA })) : null;
    const zoned = instant?.isValid && instant.toMillis() <= readAt + CLOCK_SKEW_MS ? instant : null;
    const event: CarrierEvent = {
      ...(zoned ? { time: zoned.toISO({ suppressMilliseconds: true }), time_zone: CHINA, time_zone_basis: 'place' } : {}),
      local_time: wall, ...(place ? { location: place } : {}), description, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    const key = JSON.stringify(event);
    if (seen.has(key)) return;
    seen.add(key);
    events.push(event);
  });
  if (!events.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned rows without wording`);

  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    ...(latest.provider_code ? { provider_code: latest.provider_code } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    ...(handoff ? { destination_country: 'CN', delivery_carrier: handoff.carrier, delivery_tracking_number: handoff.number } : {}),
    events,
  };
}
