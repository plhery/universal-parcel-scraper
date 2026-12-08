/**
 * 360 Zebra's tracking page posts the numbers to `/Tracking/TrackingStatus?trackingNbrs=…` and shows the
 * HTML it answers: per number, a block that echoes it and lists its rows newest first, a clock and a
 * sentence each, or reads 没有找到这个跟踪号的结果 for a number it does not know.
 *
 * Its rows run on three clocks. Its own system's rows, at its Californian warehouse and the final
 * 包裹已送达, carry fractions of a second and are UTC: that note follows the Chinese courier's delivery
 * by about half an hour when read so, and the warehouse's rows then fall in its working day. The line
 * haul's milestones, to the minute under `[LAX, US]` or `[CN]`, state no zone and keep their wall clocks.
 * The Chinese courier's rows it relays, under a Chinese city or none, are on China's clock.
 *
 * The reader keeps each row's place, clock and sentence, less asides in parentheses, a parcel point's
 * address, and the clauses that name a courier or a phone, give advice or advertise. It reads the
 * courier the parcel was handed to from the number cleared parcels get for their last leg.
 */
import { DateTime } from 'luxon';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, firstOccurrence } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/text.js';
import { statusMap, zebraStage } from './status.js';

export const PROVIDER = '360 Zebra';
export const ZEBRA_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
const CLOCK_SKEW_MS = 3_600_000;
const CHINA = 'Asia/Shanghai';
// Five letters and eight digits on its numbers; the page takes any code.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const NOT_FOUND = '没有找到这个跟踪号的结果';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const ITEM = /<div\b[^>]*class="dcc-item"[^>]*>([\s\S]*?)(?=<div\b[^>]*class="dcc-item"|$)/gi;
const ECHO = /<p\b[^>]*class="dcci-number[^"]*"[^>]*>([^<]{0,80})<\/p>/i;
const ERROR = /<p\b[^>]*class="error-txt[^"]*"[^>]*>([^<]{0,200})<\/p>/i;
const ROW = /<p\b[^>]*class="create-time[^"]*"[^>]*>([^<]{0,40})<\/p>\s*(?:<p\b[^>]*class="state-icon[^"]*"[^>]*>\s*<\/p>\s*)?<p\b[^>]*class="state-txt[^"]*"[^>]*>([\s\S]{0,4000}?)<\/p>/gi;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(\.\d{1,7})?$/;
// `[place]` heads its own rows and the line haul's, `[]` without one, and the Chinese courier's under a city.
const PLACE = /^\[([^[\]]{0,60})\]\s*/u;
const CJK = /[一-鿿]/u;
// A clause that names or reaches a person or a phone, or the last leg's number.
const CONTACT = /电话|电联|手机|热线|投诉|联系|交给|签收人|代收人|收件人|取件码|末段单号|(?:快递员|小哥|派件员|派送员|配送员|业务员|司机)\s*[【:：]|(?<!\d)\d{5,}|\d{3}\*{2,}\d{2,}/u;
// A clause that only courts the recipient or advertises a site.
const COURTESY = /体验|倾听|改进|信任|支持|放心|稍等|期待|守护|不负|光伏|低碳|零碳|绿色|动力|感谢|满意|评价/u;
const ONWARD = /末段单号\s*[:：]\s*([A-Z0-9]{8,30})/u;
// Its own system's and the line haul's scans, the more telling first.
const OWN_SCANS = /包裹已送达|清关完成|目的港到达|始发港出发|确认出运|清关袋已就绪|出库准备完成|已出库|管道已分配|维数和重量已测量|到达物流中心|收到包裹信息/u;
// The Chinese courier's scans the shared rules do not stage, or stage otherwise.
const COURIER_SCANS = /已派送至本人|已派送成功|正在派送途中|已收取快件/u;

/** A 360 Zebra number, without spaces or hyphens. */
export function normalizeZebraNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 30 letters and digits`);
  return number;
}

/**
 * A row's sentence without asides in parentheses, a parcel point's address, and the clauses that name
 * a courier or a phone, begin with advice or court the recipient.
 */
export function zebraWording(value: string): string {
  let text = value;
  for (let pass = 0; pass < 4; pass += 1) text = text.replace(/[(（][^()（）]{0,300}[)）]/gu, '');
  // A parcel point is named 【name，地址：address】.
  text = text.replace(/(【[^【】]{0,60}?)[，,]\s*地址[:：][^【】]{0,200}】/gu, '$1】');
  const kept: string[] = [];
  // A comma inside brackets ends no clause.
  for (const clause of text.split(/(?<=[，,；;。！!])(?![^【】]*】)/u)) {
    const words = clause.trim();
    if (!words || /^[,，;；。！!]+$/u.test(words) || /^[如请]/u.test(words) || CONTACT.test(words) || COURTESY.test(words)) continue;
    kept.push(words);
  }
  return clean(kept.join(''), 300).replace(/\s*【/gu, '【').replace(/】\s+/gu, '】').replace(/^[\s,，;；:：。！!、]+|[\s,，;；:：。！!、]+$/gu, '');
}

/** The instant a row's clock stands for, and how its zone was chosen; null for a clock that states none. */
function rowTime(wall: string, fraction: boolean, place: string | undefined, readAt: number): Pick<CarrierEvent, 'time' | 'time_zone' | 'time_zone_basis'> | null {
  // Its own system writes UTC; the Chinese courier's rows come under a Chinese city or none.
  const zone = fraction ? { zone: 'UTC', basis: 'carrier' } : place === undefined || CJK.test(place) ? { zone: CHINA, basis: 'place' } : null;
  if (!zone) return null;
  const instant = firstOccurrence(DateTime.fromISO(wall, { zone: zone.zone }));
  if (!instant.isValid || instant.toMillis() > readAt + CLOCK_SKEW_MS) return null;
  return { time: instant.toISO({ suppressMilliseconds: true }), time_zone: zone.zone, time_zone_basis: zone.basis };
}

/** The courier a cleared parcel was handed to, by the number it gets for its last leg. */
function handoffOf(sentences: readonly string[], number: string): { carrier: string; number: string } | null {
  for (const sentence of sentences) {
    const onward = ONWARD.exec(sentence)?.[1];
    if (!onward || onward === number) continue;
    const match = detectCarrierMatch(onward);
    return match.confidence === 'high' && match.carrier !== 'unknown' ? { carrier: match.carrier, number: onward } : null;
  }
  return null;
}

/** The number's rows, newest first. */
export function parseZebraReply(html: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeZebraNumber(raw);
  const items = [...html.matchAll(ITEM)].map((match) => match[1]!);
  if (!items.length) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without an answer`);
  }
  const item = items.find((candidate) => normalizeTrackingNumber(textFromHtml(ECHO.exec(candidate)?.[1] ?? '', 80)) === number);
  if (!item) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const rows = [...item.matchAll(ROW)];
  if (!rows.length) {
    if (textFromHtml(ERROR.exec(item)?.[1] ?? '', 200).includes(NOT_FOUND)) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a number without rows`);
  }
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many rows`);

  const seen = new Set<string>();
  const sentences: string[] = [];
  const events: CarrierEvent[] = [];
  for (const [, stamp, body] of rows) {
    const clock = CLOCK.exec(textFromHtml(stamp!, 40));
    const date = clock && calendarDay(+clock[1]!, +clock[2]!, +clock[3]!);
    if (!clock || !date) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const sentence = textFromHtml(body!, 4000);
    sentences.push(sentence);
    const placed = PLACE.exec(sentence);
    const place = placed ? clean(placed[1], 60) : undefined;
    const description = zebraWording(placed ? sentence.slice(placed[0].length) : sentence);
    if (!description) continue;
    // Its own rows and the line haul's name a place in Latin letters, or none in brackets.
    const own = place !== undefined && !CJK.test(place);
    const code = (own ? OWN_SCANS : COURIER_SCANS).exec(description.replace(/【[^】]*】/gu, ''))?.[0];
    const staged = zebraStage(code, description);
    const wall = `${date}T${clock[4]}`;
    const zoned = rowTime(wall, Boolean(clock[5]), place, readAt);
    const event: CarrierEvent = {
      ...(zoned ?? {}), ...(zoned?.time_zone === 'UTC' ? {} : { local_time: wall }),
      ...(place ? { location: place } : {}), description, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    const key = JSON.stringify(event);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  if (!events.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned rows without wording`);

  // The page lists the rows newest first across its clocks; that order stands.
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const handoff = handoffOf(sentences, number);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    ...(latest.provider_code ? { provider_code: latest.provider_code } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    ...(handoff ? { destination_country: 'CN', delivery_carrier: handoff.carrier, delivery_tracking_number: handoff.number } : {}),
    events,
  };
}
