/**
 * YFHEX's express lookup, `api.yfhex.com:8443/getTracking?firstbillid=…`, answers a JSON list of a
 * waybill's rows, newest first by their wall clocks: `FirstBillID`, `ProcessTime`, a sentence in
 * `FlowStep`, a place in `ProcessNotes`, and for a parcel handed to an international carrier its
 * name in `AgentName` and its number in `SecondBillID`. It answers an empty list for a number it
 * does not list, as for the small-parcel numbers only its other tracker reads, so that list proves
 * nothing about the parcel.
 *
 * The international carrier's rows and its line system's end with the offset of their clock,
 * `(Timezone:+09:00)` or `(Timezone:-6)`, which each keeps. YFHEX's network rows and the Chinese and
 * Taiwanese couriers' it relays state none and are read on China's clock. The list is ordered by wall
 * clocks across offsets, so the reader orders it by the instants they stand for.
 *
 * The reader keeps each row's place and sentence, with the courier, their phone and who took the
 * parcel, less its scanners' and collectors' names, the transfer number and advertising. It reads
 * the international carrier as the delivery partner when it names FedEx, and the number alone when it names none.
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay, firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { statusMap, yfhexCode, yfhexStage } from './status.js';

export const PROVIDER = 'YFHEX';
export const YFHEX_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
const CLOCK_SKEW_MS = 3_600_000;
const CHINA = 'Asia/Shanghai';
// Ten or twelve digits on its express waybills; the lookup takes any code.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)$/;
// The international carrier's rows end with their clock's offset, in hours or as ±hh:mm.
const OFFSET = /\(\s*Timezone\s*:\s*([+-]?)(\d{1,2})(?::?([0-5]\d))?\s*\)\s*$/iu;
// Relayed Taiwanese rows repeat their clock at the start.
const LEADING_CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?\s*/u;
// A clause that gives a phone, a hotline, an app, a note, advice or thanks, or the transfer number.
const CONTACT = /电话|致电|热线|联系|手机|微信|小程序|关注|感谢|如有|如遇|猜您|为您|疑问|建议|备注|签收图片|中转单号|(?<!\d)\d{5,}|\d{3}\*{2,}\d{2,}/u;
// A clause that advertises the courier's app or thanks the reader.
const ADVERT = /微信|小程序|关注|感谢|猜您/u;
// Who took the parcel, in a domestic courier's delivery: "已被【…】【签收】".
const SIGNER = /已被【([^【】]{1,30})】\s*【签收】/u;
const PARTNERS: ReadonlyMap<string, string> = new Map([['FEDEX', 'fedex']]);

type Row = Record<string, unknown>;

/** A YFHEX number, without spaces or hyphens. */
export function normalizeYfhexNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 30 letters and digits`);
  return number;
}

// A comma inside brackets ends no clause.
const clausesOf = (text: string): string[] => text.split(/(?<=[，,；;。！!])(?![^【】]*】)/u).map((clause) => clause.trim())
  .filter((clause) => clause && !/^[,，;；。！!]+$/u.test(clause));
const sentenceOf = (clauses: string[]): string => clean(clauses.join(''), 500)
  .replace(/(?<=\p{Script=Han}|】)\s+(?=\p{Script=Han}|【)/gu, '').replace(/^[\s,，;；:：。！!、]+|[\s,，;；:：。！!、]+$/gu, '');

/** A row's sentence as it is shown: without its scanners' and collectors' names, the transfer number, an empty note and advertising. */
export function yfhexSentence(value: string): string {
  return sentenceOf(clausesOf(value
    .replace(/[,，]?\s*扫描员是【[^【】]{0,30}】/gu, '')
    .replace(/由【[^【】]{0,30}】(?=已进行)/gu, '')
    .replace(/的【[^【】]{0,30}】(?=已收件)/gu, '')
    .replace(/[,，]?\s*中转单号\s*[:：]?\s*【[^【】]*】/gu, '')
    .replace(/[,，]?\s*备注【[\s/-]*】/gu, '')).filter((clause) => !ADVERT.test(clause)));
}

/**
 * The words a row's stage is read from: its sentence without the people it names (scanners, collectors, couriers,
 * the signatory), the transfer number, and the clauses that give a phone, a hotline, advice or thanks.
 */
export function yfhexWording(value: string): string {
  const text = value
    .replace(/[,，]?\s*扫描员是【[^【】]{0,30}】/gu, '')
    .replace(/由【[^【】]{0,30}】(?=已进行)/gu, '')
    .replace(/的【[^【】]{0,30}】(?=已收件)/gu, '')
    .replace(/的?业务员\s*【[^【】]{0,30}】/gu, '')
    .replace(/已被【[^【】]{0,30}】【签收】/gu, '已签收')
    .replace(/【[^【】]{0,120}\d{5,}[^【】]{0,120}】/gu, '');
  return sentenceOf(clausesOf(text).filter((clause) => !CONTACT.test(clause)));
}

const text = (row: Row, key: string, max: number) => (typeof row[key] === 'string' ? clean(row[key], max) : '');

/** The facility or town a row names, the postcode FedEx adds as a part of its own; its three-digit code for Hong Kong is none. */
function placeOf(row: Row): string | undefined {
  const [, place = '', code = ''] = /^(.*?)(?:\s+(\d{3,6}))?$/u.exec(text(row, 'ProcessNotes', 120)) ?? [];
  if (!place || place.length > 60) return undefined;
  return code.length > 3 ? `${place}, ${code}` : place;
}

/** A row's instant: on the offset it states, else on China's clock; null for one after the lookup. */
function instantOf(wall: string, stated: RegExpExecArray | null, readAt: number): { time: DateTime; stated: boolean } | null {
  let time: DateTime;
  if (stated) {
    const hours = Number(stated[2]);
    if (hours > 14) return null;
    time = DateTime.fromISO(`${wall}${stated[1] || '+'}${String(hours).padStart(2, '0')}:${stated[3] ?? '00'}`, { setZone: true });
  } else time = firstOccurrence(DateTime.fromISO(wall, { zone: CHINA }));
  return time.isValid && time.toMillis() <= readAt + CLOCK_SKEW_MS ? { time, stated: Boolean(stated) } : null;
}

/** The waybill's rows, newest first. */
export function parseYfhexReply(body: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeYfhexNumber(raw);
  let payload: unknown;
  try {
    payload = JSON.parse(body.replace(/^\uFEFF/u, ''));
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid tracking response`);
  }
  if (!Array.isArray(payload)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid tracking response`);
  // An empty list for a number the express lookup does not list: its answer, though the small-parcel tracker may know it.
  if (!payload.length) throw new IndeterminateError(PROVIDER, `${PROVIDER}'s express lookup does not list the number`, { reason: 'portal_not_found' });
  if (payload.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many rows`);
  const rows = (payload as unknown[]).filter((row): row is Row => typeof row === 'object' && row !== null && !Array.isArray(row));
  if (rows.length !== payload.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
  const own = rows.filter((row) => normalizeTrackingNumber(text(row, 'FirstBillID', 64)) === number);
  if (!own.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);

  const seen = new Set<string>();
  const read: { event: CarrierEvent; at: number }[] = [];
  let signer = '';
  for (const row of own) {
    const clock = CLOCK.exec(text(row, 'ProcessTime', 40));
    const date = clock && calendarDay(+clock[1]!, +clock[2]!, +clock[3]!);
    if (!clock || !date) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const step = text(row, 'FlowStep', 2000).replace(LEADING_CLOCK, '');
    const stated = OFFSET.exec(step);
    const sentence = stated ? step.slice(0, stated.index) : step;
    const wording = yfhexWording(sentence);
    if (!wording) continue;
    const description = yfhexSentence(sentence) || wording;
    const wall = `${date}T${clock[4]}`;
    const instant = instantOf(wall, stated, readAt);
    const code = yfhexCode(wording);
    const staged = yfhexStage(code, wording);
    signer ||= staged?.stage === 'delivered' ? clean(SIGNER.exec(sentence)?.[1], 60) : '';
    const location = placeOf(row);
    const event: CarrierEvent = {
      ...(instant ? { time: instant.time.toISO({ suppressMilliseconds: true })! } : {}),
      ...(instant && !instant.stated ? { time_zone: CHINA, time_zone_basis: 'carrier' } : {}),
      ...(instant?.stated ? {} : { local_time: wall }),
      ...(location ? { location } : {}), description, ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    const key = JSON.stringify(event);
    if (seen.has(key)) continue;
    seen.add(key);
    read.push({ event, at: instant ? instant.time.toMillis() : Date.parse(`${wall}Z`) - 8 * 3_600_000 });
  }
  if (!read.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned rows without wording`);

  // The list is ordered by wall clocks across offsets; the instants order it. Ties keep the list's order.
  const events = read.map((entry, index) => ({ ...entry, index }))
    .sort((left, right) => right.at - left.at || left.index - right.index).map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const handed = own.find((row) => PARTNERS.has(text(row, 'AgentName', 40).toUpperCase()));
  const onward = normalizeTrackingNumber(text(own[0]!, 'SecondBillID', 64));
  const relayed = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/.test(onward) && onward !== number;
  const partner = handed && relayed ? PARTNERS.get(text(handed, 'AgentName', 40).toUpperCase()) : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    ...(latest.provider_code ? { provider_code: latest.provider_code } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    // The courier of the round with their phone, and what else a domestic courier's sentences name.
    ...relayedFields(events, stage),
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    ...(stage === 'delivered' && signer ? { signed_by: signer } : {}),
    ...(partner ? { delivery_carrier: partner } : {}),
    ...(relayed ? { delivery_tracking_number: onward } : {}),
    events,
  };
}
