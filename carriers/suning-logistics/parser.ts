/**
 * Suning's waybill query page opens each waybill's rows with `home/queryLogisticsDetail.htm`, which
 * takes `expressNo` in a form post, without the slider CAPTCHA's token the page's list asks for. It
 * answers JSON: `stepList` rows of a China wall clock in `time` and a sentence in `context`, oldest
 * first, or the number alone in `expressNo` for a waybill it does not know.
 *
 * The reader keeps each row's clock, its sentence and the centre the sentence names first. It takes out
 * any clause that names a courier, the signatory or a phone.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, suningStage } from './status.js';

export const PROVIDER = 'Suning Logistics';
export const SUNING_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// SN and thirteen letters and digits on its parcels, digits alone on a store's; the page takes any code.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|_____tmd_____|waf\.tencent|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)$/;
// A clause that names or reaches a person: a courier or signatory in brackets, a phone, masked or not.
const CONTACT = /(?:快递人员|快递员|派件员|派送员|配送员|业务员|司机|签收人|代收人|收件人|收货人)[:：]?\s*【|\d{3}\*{2,}\d{2,}|(?<!\d)\d{7,}|(?:电话|手机)[:：]?\s*\d/u;
const PLACE = /【([^【】]{1,60})】/u;
// The scans its sentences are built around, the more telling first.
const CODES = /返货完成|拒收|改期|要求更改|已签收|待快递员提货配送|发出|已到达|已揽收|门店已发货|已完成拣货|作业准备中|已安排上门/u;

/** A Suning waybill, without spaces or hyphens. */
export function normalizeSuningNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are 6 to 30 letters and digits`);
  return number;
}

/** A row's sentence without the clauses that name a person or a phone, nor an empty next stop. */
export function suningWording(value: string): string {
  const kept: string[] = [];
  // A comma inside a bracketed place ends no clause.
  for (const clause of value.replace(/[，,]?\s*下一站【\s*】/gu, '').split(/(?<=[，,；;。！!])(?![^【】]*】)/u)) {
    const words = clause.trim();
    if (words && !CONTACT.test(words)) kept.push(words);
  }
  return clean(kept.join(''), 300).replace(/^[\s,，;；:：。]+|[\s,，;；:：]+$/gu, '');
}

// "预计2026-11-09送达您手中", "下次送货时间2026-11-04", "更改后的收货日期为2026-11-04".
const DUE = /(?:预计|下次送货时间|更改后的收货日期为?)[:：]?\s*(\d{4})-(\d{2})-(\d{2})/u;

/** The day a row says the parcel is to arrive, or undefined. */
function dueDay(sentence: string): string | undefined {
  const match = DUE.exec(sentence);
  return (match && calendarDay(+match[1]!, +match[2]!, +match[3]!)) || undefined;
}

/** The scan a sentence stands for, from its words outside the brackets. */
function codeOf(description: string): string | undefined {
  return CODES.exec(description.replace(/【[^】]*】/gu, ''))?.[0];
}

/** The waybill's rows, newest first. */
export function parseSuningReply(body: string, raw: string): CarrierResult {
  const number = normalizeSuningNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const rows = reply.stepList;
  if (rows === undefined || rows === null) {
    // For a waybill it does not know, it answers the number alone.
    if (typeof reply.expressNo !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without rows or the number`);
    if (normalizeTrackingNumber(clean(reply.expressNo, 80)) !== number) {
      throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another waybill`);
    }
    throw new NotFoundError(PROVIDER);
  }
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of rows`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const sentences = new Map<CarrierEvent, string>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const clock = CLOCK.exec(typeof row.time === 'string' ? clean(row.time, 40) : '');
    const date = clock && calendarDay(+clock[1]!, +clock[2]!, +clock[3]!);
    if (!clock || !date) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const sentence = typeof row.context === 'string' ? row.context.slice(0, 2000) : '';
    const description = suningWording(sentence);
    if (!description) continue;
    const code = codeOf(description);
    const staged = suningStage(code, description);
    const location = PLACE.exec(description)?.[1]?.trim();
    const event: CarrierEvent = { local_time: `${date}T${clock[4]}`, description,
      ...(code ? { provider_code: code } : {}), ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    const key = JSON.stringify(event);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
    sentences.set(event, sentence);
  }
  if (!events.length) {
    if (!rows.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned an empty list of rows`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned rows without wording`);
  }

  // The rows come oldest first; rows on one clock keep their order.
  const position = new Map(events.map((event, index) => [event, index]));
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!) || position.get(b)! - position.get(a)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  // The newest day given stands while the parcel is on its way.
  const due = stage === 'delivered' || stage === 'returned' ? undefined : events.map((event) => dueDay(sentences.get(event)!)).find(Boolean);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    ...(latest.provider_code ? { provider_code: latest.provider_code } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: due ?? null,
    ...relayedFields(events, stage, (event) => sentences.get(event)),
    events,
  };
}
