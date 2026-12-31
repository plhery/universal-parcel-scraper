import { returnedTrackingNumber } from '../../core/detection/returned.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { isYundaDomesticWaybill } from '../../core/detection/yunda.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, PickupHours } from '../../core/result/index.js';
import { dayHours } from '../../core/result/pickupHours.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { yundaMove, yundaStatus } from './status.js';

const PROVIDER = 'Yunda Express';
const ZONE = 'Asia/Shanghai';

export function normalizeYundaNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!isYundaDomesticWaybill(number)) {
    throw new InvalidInputError(PROVIDER, 'Yunda direct tracking requires a domestic waybill number');
  }
  return number;
}

export function yundaEnvelope(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload) || !Number.isInteger(payload.code)) throw new SchemaError(PROVIDER, 'Yunda returned an invalid response envelope');
  if (payload.code !== 200) {
    const message = clean(payload.msg, 200);
    if (payload.code === 401 || /验证码|验证失败|校验失败|滑块|captcha/i.test(message)) throw new ChallengeError(PROVIDER);
    // Even a body code of 404 can mean a generic API error or empty old history.
    throw new IndeterminateError(PROVIDER, 'Yunda returned an inconclusive API error');
  }
  return payload;
}

function identityMap(value: unknown): Record<string, unknown> {
  // PHP encodes its empty associative maps as [] rather than {}.
  if (Array.isArray(value) && value.length === 0) return {};
  if (!isRecord(value)) throw new SchemaError(PROVIDER, 'Yunda returned an invalid identity map');
  return value;
}

// The code that releases a parcel at a station or locker: "取件码：0-0-0000".
const PICKUP_CODE = /[，,]?\s*取件码\s*[：:]?\s*([0-9A-Za-z][0-9A-Za-z-]{0,31})/gu;

// The courier to call and their phone, with a station's, the branch's and the complaints' phones beside them:
// "请电联快递员：<name>(<phone>)，网点电话：…，投诉电话：…". On the round a space stands for the colon, and the phone always
// follows: "<branch>(<phone>) 快递员 <name>(<phone>) 正在为您派送【95114为韵达快递员外呼专属号码，请放心接听】".
const COURIER = /快递员(?:\s*[：:]\s*|\s+(?=[^\s，,。；;：:()（）【】\d]{1,40}[(（]\s*\+?\d))(\p{L}[^，,。；;：:()（）【】\d]{0,39})(?:[(（]\s*(\+?\d[\d-]{5,19})\s*[)）])?/u;

// The stages of a scan that leave an earlier round's courier and the point it waited at behind: a new round, or the parcel moving on.
const ENDS_ROUND: ReadonlySet<string> = new Set(['out_for_delivery', 'accepted', 'in_transit', 'customs']);

// Where a parcel waits, in the sentence of that scan: "您的快件已暂存至<station>，地址：<address>，请及时领取签收".
const WAITING_AT = /已暂存至\s*([^，,。；;：:]{2,80})[，,]\s*地址\s*[：:]\s*([^，,。；;]{2,160})/u;
// The same with its hours or its telephone, "(服务热线00000000)", then its address in brackets: "您的快件已暂存至<station>(08点00-19点00)(<address>)，请及时领取签收".
const WAITING_WITHIN = /已暂存至\s*([^，,。；;：:()（）]{2,80})(?:[(（][^()（）]*(?:\d点|热线)[^()（）]*[)）])?[(（]([^()（）]{2,160})[)）]\s*[，,]\s*请/u;
const WAITING_HOURS = /^[^，,。；;：:()（）]*已暂存至[^，,。；;：:()（）]{2,80}[(（]\s*(\d{1,2})点(\d{2})\s*-\s*(\d{1,2})点(\d{2})\s*[)）]/u;
// Where it was collected, in its delivery's, with either or neither: "收件人凭取件码在【<station>(<address>)】领取".
const COLLECTED_AT = /在【([^【】()（）]{2,80})(?:[(（][^()（）]*(?:\d点|热线)[^()（）]*[)）])?[(（]([^【】]{2,160})[)）]】领取/u;

// A station's own notice in place of its address: "快件已暂存至<address>如有疑问请联系<phone>", how the parcel was signed for,
// "已签收签收人凭取货码签收", or its hours or telephone alone, "服务热线00000000".
const NOTICE = /^快件已暂存至\s*|\s*如有疑问.*$|^已签收.*$|^\D{0,6}(?:\d{1,2}点|热线).*$/gu;

/** When the station holding a parcel is open, the same every day, as the scan told it. */
function stationHours(sentence: string, readAt: string | undefined): PickupHours | undefined {
  const match = WAITING_HOURS.exec(sentence);
  const day = match && dayHours([[`${match[1]}:${match[2]}`, `${match[3]}:${match[4]}`]]);
  return day && readAt ? { time_zone: ZONE, read_at: readAt, week: Array.from({ length: 7 }, () => day) } : undefined;
}

/** The station or locker a scan's sentence names, then its address on the next line when it is not the name again. */
function pickupPoint(sentence: string, ...layouts: RegExp[]): string {
  const found = layouts.map((layout) => layout.exec(sentence)).find(Boolean) ?? [];
  const [, name = '', written = ''] = found.map((part) => part.trim());
  const address = written.replace(NOTICE, '');
  // An address that only lengthens the name, such as with the chain the station belongs to, stands for both.
  return address.startsWith(name) ? address : [name, address].filter(Boolean).join('\n');
}

/**
 * Who took a parcel, "签收人：<name>" or "已投递，收件人：<name>", without a phone written after the name; a mark that it
 * was signed for or went back names nobody.
 */
function signerOf(detail: string): string {
  const signer = /(?:签收人(?:是|为|[:：])|已投递[，,]\s*收件人\s*[:：])\s*([^，,。；;、！!【】（）()]{1,60})/u.exec(detail)?.[1]!
    .replace(/\d[\d*-]{5,}.*$/u, '').trim() ?? '';
  return /\p{L}/u.test(signer) && !/^(?:寄件人|发件人|退回|(?:已|正常)?签收)/u.test(signer) ? signer : '';
}

export function parseYunda(payload: unknown, trackingNumber: string): CarrierResult {
  const number = normalizeYundaNumber(trackingNumber);
  const envelope = yundaEnvelope(payload);
  if (!isRecord(envelope.data)) throw new SchemaError(PROVIDER);
  const orders = identityMap(envelope.data.order);
  const histories = identityMap(envelope.data.logistic);
  if ([...Object.keys(orders), ...Object.keys(histories)].some(identity => identity !== number)) {
    throw new SchemaError(PROVIDER, 'Yunda returned a different or ambiguous shipment identity');
  }
  const history = histories[number];
  // Both maps empty, after the slider passed: Yunda's own answer that it shows nothing under the number. An unknown
  // number gets it, and so does a waybill not booked yet or whose history has expired, so it rules nothing out.
  if (history === undefined && !Object.keys(orders).length && !Object.keys(histories).length) {
    throw new IndeterminateError(PROVIDER, 'Yunda lists no domestic history under the number', { reason: 'portal_not_found' });
  }
  // An order under the number, its fields blank, and no history: the waybill is booked and waits for its first scan.
  if (history === undefined && isRecord(orders[number])) {
    throw new NoHistoryError(PROVIDER, 'Yunda lists the waybill without a scan yet', { reason: 'listed' });
  }
  if (history === undefined) throw new IndeterminateError(PROVIDER, 'Yunda returned no domestic history');
  if (!isRecord(history) || !Array.isArray(history.gn) || !Array.isArray(history.gj) || history.gn.length > 1000) throw new SchemaError(PROVIDER);
  if (!history.gn.length) throw new IndeterminateError(PROVIDER, 'Yunda returned no domestic scans');

  // The official client reverses this oldest-first domestic list for display.
  // Keep its order when a clock is absent or malformed rather than sorting it
  // among dated events or borrowing another event's time.
  const events: CarrierEvent[] = [];
  let returning = false;
  let signer = '', point = '', code = '';
  let hours: PickupHours | undefined;
  let courier: Pick<CarrierResult, 'courier_name' | 'courier_phone'> = {};
  for (const raw of history.gn) {
    if (!isRecord(raw) || returnedTrackingNumber(raw.mailNo) !== number) {
      throw new SchemaError(PROVIDER, 'Yunda returned mixed or incomplete scan identities');
    }
    const label = clean(raw.status, 100);
    if (!label) throw new SchemaError(PROVIDER, 'Yunda returned a scan with no status');
    const detail = clean(raw.trackRecord, 1500);
    // An explicit return scan or sender signature establishes the leg.
    // Instructions such as "contact us if you need to return it" do not.
    if (/签收人(?:是|为|[:：])\s*(?:寄件人|发件人|退回)|已(?:退回|返回)(?:寄件人|发件人|寄件网点)|退回件扫描/.test(detail)) returning = true;
    const mapped = yundaStatus(label);
    if (mapped?.stage === 'returned') returning = true;
    const stage = returning && mapped ? returnLegStage(mapped.stage) : mapped?.stage;
    const description = returning && mapped?.stage === 'delivered' ? 'Returned to the sender'
      : returning && mapped?.stage === 'out_for_delivery' ? 'Out for delivery back to the sender'
        : returning && mapped?.stage === 'ready_for_pickup' ? 'Ready for pickup on its way back'
          : yundaMove(label, detail) ?? mapped?.wording ?? label;
    const clock = clean(raw.scanTm, 64);
    const time = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(clock)
      ? zonedTime(clock, 'yyyy-MM-dd HH:mm:ss', ZONE)?.iso : null;
    if (stage === 'delivered') signer = signerOf(detail);
    // Each round has its own courier, a parcel that moves on is with none, and the one back to the sender is nobody the
    // recipient waits for.
    if (returning || ENDS_ROUND.has(stage ?? '')) courier = {};
    const [, name, phone] = returning ? [] : COURIER.exec(detail) ?? [];
    if (name) courier = { courier_name: name.trim(), ...(phone ? { courier_phone: phone } : {}) };
    // The bracketed city is the scan's location. The sentence, which can name the courier and their phone, who signed
    // and where the parcel waits, is kept whole beside the short label, without a pickup code, which `pickup_code`
    // gives while the parcel waits.
    const sentence = detail.replace(PICKUP_CODE, '').trim();
    code = stage === 'ready_for_pickup' && !returning ? [...detail.matchAll(PICKUP_CODE)][0]?.[1] ?? '' : '';
    hours = stage === 'ready_for_pickup' && !returning ? stationHours(sentence, time ?? undefined) : undefined;
    // On the way back the point holds the parcel for its sender, and one that moves on is not collected there.
    if (returning || ENDS_ROUND.has(stage ?? '')) point = '';
    else if (stage === 'ready_for_pickup') point = pickupPoint(sentence, WAITING_AT, WAITING_WITHIN);
    else if (stage === 'delivered') {
      // The name alone says no more than the wait's own scan.
      const collected = pickupPoint(sentence, COLLECTED_AT);
      if (!point.startsWith(collected)) point = collected;
    }
    const location = /^【([\p{Script=Han}]{1,30}(?:市|县|区))】/u.exec(detail)?.[1];
    events.push({ description, ...(sentence && sentence !== description ? { original_description: sentence } : {}), provider_code: label,
      ...(time ? { time } : clock ? { provider_time_text: clock } : {}),
      ...(location ? { location } : {}), ...(stage ? { stage } : {}),
      ...(returning ? { provider_leg: 'return' } : {}) });
  }
  const seen = new Set<string>();
  const unique = events.reverse().filter(event => {
    const key = JSON.stringify({ ...event, original_description: undefined });
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  // The order's recipient address, then its city when the address does not name it.
  const order = orders[number];
  const street = isRecord(order) ? clean(order.receiverDetailAddress, 300) : '';
  const city = clean(history.receiverCity, 60);
  const address = [street, city && !street.includes(city) ? city : ''].filter(Boolean).join('\n');
  const latest = unique[0]!;
  const mapped = yundaStatus(latest.provider_code!);
  const back = latest.provider_leg === 'return';
  return { status: back ? 'exception' : mapped?.status ?? 'unknown',
    ...(latest.stage ? { current_stage: latest.stage } : {}),
    timezone: ZONE, last_status_text: latest.description, last_update: latest.time ?? null,
    ...(mapped?.stage === 'delivered' && !back && latest.time ? { delivered_at: latest.time } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(signer && latest.stage === 'delivered' ? { signed_by: signer } : {}),
    ...(code && latest.stage === 'ready_for_pickup' ? { pickup_code: code } : {}), ...courier,
    ...(point && (latest.stage === 'ready_for_pickup' || latest.stage === 'delivered') ? { pickup_point: point } : {}),
    ...(hours && latest.stage === 'ready_for_pickup' ? { pickup_hours: hours } : {}),
    events: unique.slice(0, 100) };
}
