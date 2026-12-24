import { DateTime } from 'luxon';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { auodStage, statusMap } from './status.js';

export const PROVIDER = 'AUOD';
export const CARRIER = 'auod';
// A waybill's reply is a few kilobytes.
export const AUOD_MAX_BYTES = 512 * 1024;
// B and ten digits on the public samples; the page takes any waybill code.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
// The tracker's answer for a waybill it does not know: "the waybill does not exist".
const NOT_FOUND = '运单不存在';
// "2026-09-20 07:29:49": a wall clock without a zone.
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// "清关中-2026-09-26 16:15": the warehouse repeats the row's own clock after its text.
const TRAILING_CLOCK = /\s*-\s*\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/u;
// A row the courier in China wrote, dated on China's clock: "您的快件…" or a branch first, "【…】正在为您派件"
// (YTO's own wording). AUOD's own rows name no branch in brackets.
const RELAYED = /^(?:您的快件|【[^【】]{1,60}】)/u;
const CHINA = 'Asia/Shanghai';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const MAX_ROWS = 300;
// Couriers in China the waybill's hand-off may name, as the tracker names them.
const COURIERS: readonly (readonly [RegExp, string])[] = [
  [/圆通/u, 'yto'], [/顺丰/u, 'sf-express'], [/中通/u, 'zto'], [/申通/u, 'sto'], [/韵达/u, 'yunda'], [/京东/u, 'jd-logistics'],
  [/邮政|EMS/iu, 'china-post'],
];
// A clause that names or reaches a person: a courier, a collector, a signer, a station's or hotline's phone.
const CONTACT = /电话|手机|致电|联系|电联|热线|客服|快递员|快递小哥|投递员|派送员|派件员|收派员|配送员|业务员|揽收人|揽件人|签收人|代收人|收件人|收货人|(?<![A-Z\d])\d{5,}/iu;
// A courier's closing words that say nothing about the parcel.
const FILLER = /^(?:如有|如遇|感谢|期待)/u;
// "【安徽省…巴黎春天】的岳佐举正在为您派件": the courier between the branch and the round.
const COURIER_NAME = /(】)的[^【】，,；;。！!]{1,12}?(正在为您派件)/gu;
// A bracket that gives a phone or a contact, inside a row or as a closing 【物流问题请致电…】.
const CONTACT_BRACKET = /[（(][^（）()]{0,200}[）)]|【[^【】]{0,200}】/gu;
const PLACE = /【([^【】]{1,60})】/u;

/** A waybill on AUOD's tracker, without spaces or hyphens. */
export function normalizeAuodNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'AUOD waybills are 6 to 30 letters and digits');
  return number;
}

/** A reply that is not the tracker's JSON: a browser check, or a changed route. */
export function notJson(body: string): never {
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
}

/**
 * A row's text without the people and phones it names: a bracket that gives a contact goes, the courier named
 * before a delivery round goes, then every clause that reaches a person or only closes the courier's message.
 */
export function auodText(value: string): string {
  const text = value.replace(/<[^>]*>/gu, ' ').replace(CONTACT_BRACKET, (whole) => (CONTACT.test(whole) ? '' : whole))
    .replace(COURIER_NAME, '$1$2');
  const kept: string[] = [];
  // A comma inside a bracketed place ends no clause.
  for (const clause of text.split(/(?<=[，,；;。！!])(?![^【】]*】)/u)) {
    const words = clause.trim();
    if (words && !CONTACT.test(words) && !FILLER.test(words)) kept.push(words);
  }
  return clean(kept.join(''), 300).replace(/^[\s,，;；:：。]+|[\s,，;；:：。]+$/gu, '');
}

interface Waybill {
  readonly number: string;
  readonly courier: string;
  readonly onward: string;
  readonly port: string;
}

/**
 * The waybill and its rows. `{"result":false,"msg":"运单不存在"}` is the tracker's answer for a waybill it does
 * not know; any other refusal is inconclusive, and a status code the page treats as a lapsed session is too.
 */
function readReply(payload: unknown): { waybill: Waybill | null; rows: unknown[] } {
  if (!isRecord(payload) || typeof payload.result !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (!payload.result) {
    if (payload.msg === NOT_FOUND && payload.data == null && payload.statusCode == null) {
      throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
    }
    throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  }
  const data = payload.data;
  if (!isRecord(data) || !Array.isArray(data.hisList) || data.hisList.length > MAX_ROWS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  }
  const info = data.wbInfo;
  if (info != null && !isRecord(info)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid waybill`);
  const text = (value: unknown) => (typeof value === 'string' ? clean(value, 60) : '');
  const waybill = info ? { number: normalizeTrackingNumber(text(info.wayBillCode)), courier: text(info.expressCorpName),
    onward: normalizeTrackingNumber(text(info.expressCode)), port: text(info.portName) } : null;
  return { waybill, rows: data.hisList as unknown[] };
}

/** The courier in China and its waybill, when the tracker names one courier whose own rules offer the number. */
function handoffOf(waybill: Waybill | null, number: string): { carrier: string; number: string } | null {
  if (!waybill?.onward || waybill.onward === number) return null;
  const named = COURIERS.filter(([name]) => name.test(waybill.courier)).map(([, carrier]) => carrier);
  if (named.length !== 1 || !(detectCarrierMatch(waybill.onward).candidates as string[]).includes(named[0]!)) return null;
  return { carrier: named[0]!, number: waybill.onward };
}

/** A relayed row's instant on China's clock, unless that would put it after the read. */
function onChinaClock(local: string, readAt: number): Partial<CarrierEvent> {
  const instant = firstOccurrence(DateTime.fromISO(local, { zone: CHINA }));
  return instant.toMillis() <= readAt + CLOCK_SKEW_MS
    ? { time: instant.toISO({ suppressMilliseconds: true })!, time_zone: CHINA, time_zone_basis: 'place' } : {};
}

interface Read {
  readonly local: string;
  readonly tie: number;
  readonly event: CarrierEvent & { local_time: string };
  /** The row's whole text, when the courier in China wrote it. */
  readonly sentence: string;
}

/**
 * AUOD's history for one waybill, newest first: the reply of `getRouterList`, `{result, data: {wbInfo,
 * hisList}}`, whose rows are a text (`toStatus`) and a wall clock (`createDate`) without a zone. The Sydney
 * warehouse, flight and clearance rows keep their wall clock alone, as the tracker's own clock runs on China
 * time while the warehouse is in Sydney. The courier's rows relayed after clearance (`您的快件…`, `【…】…`) are
 * dated on China's clock. The waybill's courier in China and its number become the delivery carrier and its tracking
 * number when that courier's rules offer the number. Couriers, collectors and phones are taken out of the rows; the
 * courier of the round, who signed and the point that holds the parcel go in their fields.
 */
export function parseAuod(payload: unknown, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeAuodNumber(raw);
  const { waybill, rows } = readReply(payload);
  if (waybill?.number && waybill.number !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another waybill`);
  const seen = new Set<string>();
  const read: Read[] = [];
  for (const [index, entry] of rows.entries()) {
    if (!isRecord(entry) || typeof entry.toStatus !== 'string' || entry.toStatus.length > 4000 || typeof entry.createDate !== 'string') {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    }
    const clock = CLOCK.exec(entry.createDate.trim());
    const local = clock ? `${clock[1]}T${clock[2]}` : '';
    const parsed = DateTime.fromISO(local, { zone: 'UTC' });
    if (!clock || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    }
    const relayed = RELAYED.test(entry.toStatus.trim());
    const description = auodText(entry.toStatus).replace(TRAILING_CLOCK, '');
    if (!description) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const place = relayed ? PLACE.exec(description)?.[1]?.trim() : undefined;
    const staged = auodStage(description);
    read.push({ local, tie: index, sentence: relayed ? entry.toStatus : '', event: {
      ...(relayed ? onChinaClock(local, readAt) : {}), local_time: local, ...(place ? { location: place } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  if (!read.length) throw new NoHistoryError(PROVIDER);
  // The reply lists the rows newest first; equal clocks keep its order.
  const events = read.sort((left, right) => right.local.localeCompare(left.local) || left.tie - right.tie).map((entry) => entry.event);
  const handoff = handoffOf(waybill, number);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const sentences = new Map(read.map((entry) => [entry.event as CarrierEvent, entry.sentence]));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time,
    expected_delivery: null,
    ...(handoff || waybill?.port || events.some((event) => event.time_zone === CHINA) ? { destination_country: 'CN' } : {}),
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    ...(handoff ? { delivery_carrier: handoff.carrier, delivery_tracking_number: handoff.number } : {}),
    events,
  };
}
