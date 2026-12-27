import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { sinceLastMove } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult, PickupHours } from '../../core/result/index.js';
import { dayHours } from '../../core/result/pickupHours.js';
import { atTheDoor, holdingPoint } from '../../core/result/relayed.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { isStoReturnScan, STO_RETURN_LEG, STO_RETURN_STARTED, STO_ROUNDS, stoScan } from './status.js';

export const STO_PROVIDER = 'STO Express';
const ZONE = 'Asia/Shanghai';
const MAX_SCANS = 500;

/** Current waybills have fifteen digits; twelve- and thirteen-digit ones are older. */
export function normalizeStoNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^(?:\d{12,13}|\d{15})$/.test(number)) {
    throw new InvalidInputError(STO_PROVIDER, 'STO requires a 12-, 13- or 15-digit waybill number');
  }
  return number;
}

/**
 * The scanning facility and its province and city, as the places lookup reads
 * Chinese towns ("广东广州转运中心, 广东省广州市"). Facility names alone abbreviate both. A city that is its own
 * province comes as both ("上海", "上海市") and is named once.
 */
function scanLocation(scan: Record<string, unknown>): string {
  const province = clean(scan.opOrgProvinceName, 50);
  const city = clean(scan.opOrgCityName, 50);
  const region = province && city && !city.startsWith(province) ? `${province}${city}` : city || province;
  return [clean(scan.opOrgName, 100), region].filter(Boolean).join(', ');
}

/** A scan's weight in kilograms; a scan that did not weigh the parcel has 0.0 or none. */
function scanWeight(value: unknown): number | undefined {
  const text = typeof value === 'number' ? String(value) : clean(value, 20);
  const weight = /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
  return weight > 0 && weight <= 100_000 ? weight : undefined;
}

// A station or locker scan's memo gives the code that releases the parcel: "取件码：0-0-0000".
const PICKUP_CODE = /取件码\s*[：:]\s*([0-9A-Za-z][0-9A-Za-z-]{0,31})/;
// The same memo names the station or locker, and mostly its address: "快件已到达<station>，地址：<address>，取件码：…",
// "您的包裹已存放至【<station>】，取件地址：【<address>】，…", "已存放至【<station>】，记得来【<address>】取它回家",
// "已放入<station>，请您尽快前往<address>领取您的包裹", "已存放至【<chain>】【<station>】", "已由<station>代收",
// "已被【<locker>】代收，请及时取件", "快件已暂存至<station>，如有疑问请联系…". The bracket of an address can close on the hours.
const POINT_AND_ADDRESS = [
  /已(?:到达|存放至)\s*【?([^，,。；;：:【】]{2,80})】?[，,]\s*(?:取件)?地址\s*(?:[：:]?\s*【([^【】]{2,200})】|[：:]\s*([^，,。；;【】]{2,160}))/u,
  /已存放至\s*【([^【】]{2,80})】\s*【([^【】]{2,160})】/u,
  /已存放至\s*【([^【】]{2,80})】[，,]\s*记得来\s*【([^【】]{2,160})】\s*取/u,
  /已放入\s*([^，,。；;：:【】]{2,80})[，,]\s*请您?尽快前往\s*([^，,。；;【】]{2,160}?)\s*领取/u,
];
const POINT_ALONE = [/已(?:存放|暂存)至\s*【([^【】]{2,80})】/u, /已暂存至\s*([^，,。；;：:【】]{2,80}(?:站|店|柜|点|超市))\s*(?=[，,。；;]|$)/u,
  /已由\s*([^，,。；;：:【】]{2,80}(?:站|店|柜|点|超市))\s*代收/u,
  /已被\s*【([^【】]{2,80}(?:站|店|柜|点|超市))】\s*代收/u];
// What a bracket holds after the address, or instead of it.
const NO_ADDRESS = /[\s，,；;（(]*(?:营业时间|请?凭?(?:取[件货](?:码|编?号)|提货码|开箱码|验证码|密码)|货架[号：:]|\d{1,2}[:：]\d{2}|(?:联系|投诉)?(?:电话|手机号)|0\d{2,3}-?\d{7}|\d{7}).*$/u;

/** The station or locker a memo names, then its address. A locker's memo without one leaves it to the scan's `bizEmpName`, a courier's in other scans. */
function pickupPoint(memo: string, scan: Record<string, unknown>): string {
  for (const pattern of POINT_AND_ADDRESS) {
    const match = pattern.exec(memo);
    const address = (match?.[2] ?? match?.[3])?.replace(NO_ADDRESS, '').trim();
    if (address && /\p{L}/u.test(address) && !atTheDoor(match![1]!.trim())) return `${match![1]!.trim()}\n${address}`;
  }
  // "快件已到达[<chain>]<station>，请您及时取件", as other Chinese carriers word it.
  const shared = holdingPoint(memo);
  if (shared.includes('\n')) return shared;
  const name = POINT_ALONE.map(pattern => pattern.exec(memo)?.[1]?.trim()).find(Boolean) ?? shared;
  if (!name || atTheDoor(name)) return '';
  const locker = scan.scanType === '柜机代收' ? clean(scan.bizEmpName, 160) : '';
  return locker.endsWith('柜') && locker !== name ? `${name}\n${locker}` : name;
}

// "营业时间【08:30-20:30】", "营业时间09:00-18:00": the same every day.
const OPEN = /营业时间\s*[：:]?\s*【?\s*(\d{1,2}:\d{2})\s*[-~—至]\s*(\d{1,2}:\d{2})/u;
// Another time or a day in the memo makes them those of a part of the day or the week, unless it is the last day to
// collect ("请于12月28日前取件") or a street's name ("五一路").
const OTHER_HOURS = new RegExp([String.raw`\d[:：.]\d{2}(?!\d)|(?<!\d)\d{4}\s*[-~—至]\s*\d{4}(?!\d)|[\d一二三四五六七八九十][点时]`,
  '[上下]午|晚上|周[一二三四五六日天末\\d１-７]|星期|礼拜|休(?!闲|息站)|节日|假|春节|国庆|[夏冬]季|工作日|除外|暂停',
  '元旦|除夕|大年|过年|春运|正月|腊月|初[一二三四五六七八九十]|(?:清明|五一|端午|中秋)(?![路街桥]|广场|大道)',
  '\\d月(?!\\d{1,2}[日号]之?前[^，,。；;]{0,6}[取领])|不开|关门|闭店|停业|停止营业|不营业|打烊|歇业|盘点|中午|每月|隔[天日]|[单双]日'].join('|'), 'u');

/** When the station a memo names is open, as the scan told it. */
function stationHours(memo: string, readAt: string | undefined): PickupHours | undefined {
  const match = OPEN.exec(memo);
  const day = match && !OTHER_HOURS.test(memo.replace(match[0], '').replaceAll('全年无休', '')) && dayHours([[match[1], match[2]]]);
  return day && readAt ? { time_zone: ZONE, read_at: readAt, week: Array.from({ length: 7 }, () => day) } : undefined;
}

/** A memo as STO words it, without the pickup code, which `pickup_code` gives while the parcel waits. */
function memoSentence(memo: string): string {
  return memo.replace(/[，,]?\s*取件码\s*[：:]\s*[0-9A-Za-z][0-9A-Za-z-]{0,31}/gu, '').trim();
}

/** The courier of a round and their phone. */
function courierOf(scan: Record<string, unknown>): Pick<CarrierResult, 'courier_name' | 'courier_phone'> {
  const name = clean(scan.bizEmpName, 60), phone = clean(scan.bizEmpPhone, 30);
  return { ...(/\p{L}/u.test(name) ? { courier_name: name } : {}), ...(/^\+?\d[\d -]{4,}$/.test(phone) ? { courier_phone: phone } : {}) };
}

/** The getExternalTrace reply: an envelope around the requested waybill's scans, newest first. */
export function parseSto(payload: unknown, trackingNumber: string): CarrierResult {
  const number = normalizeStoNumber(trackingNumber);
  if (!isRecord(payload) || typeof payload.success !== 'boolean') {
    throw new SchemaError(STO_PROVIDER, 'STO returned an invalid response envelope');
  }
  if (!payload.success) {
    const code = clean(payload.errorCode, 64);
    // The page's request signature was missing or refused: the constant may have changed.
    if (['VERIFY_MISSING', 'VERIFY_FAIL'].includes(code)) {
      throw new ChallengeError(STO_PROVIDER, 'STO refused the request signature');
    }
    throw new IndeterminateError(STO_PROVIDER, /^[A-Z][A-Z0-9_]*$/.test(code)
      ? `STO returned the error ${code}` : 'STO returned an inconclusive error');
  }
  if (!Array.isArray(payload.data) || payload.data.length > MAX_SCANS) {
    throw new SchemaError(STO_PROVIDER, 'STO returned an invalid scan list');
  }
  // Unknown and expired waybills both answer an empty list.
  if (!payload.data.length) throw new NotFoundError(STO_PROVIDER);
  const scans: unknown[] = payload.data;
  if (scans.some(scan => !isRecord(scan) || clean(scan.waybillNo, 64) !== number)) {
    throw new SchemaError(STO_PROVIDER, 'STO returned a different or mixed shipment identity');
  }

  const events: CarrierEvent[] = [];
  let returning = false;
  let weight: number | undefined;
  // Who signed for the newest delivery, and the code and the point of the newest station or locker scan.
  let signer = '';
  let code = '';
  let point = '';
  let hours: PickupHours | undefined;
  // The courier of the newest round that names one.
  let courier: Pick<CarrierResult, 'courier_name' | 'courier_phone'> = {};
  let round: CarrierEvent | undefined;
  // Read oldest first, so that a return scan puts the later delivery-side scans on the way back.
  for (const scan of [...scans as Record<string, unknown>[]].reverse()) {
    const type = clean(scan.scanType, 32);
    if (!type) throw new SchemaError(STO_PROVIDER, 'STO returned a scan without a type');
    const mapped = stoScan(type);
    // A scan type naming a return (退回, 退件) starts the trip back to the sender.
    const returnScan = isStoReturnScan(type);
    if (returnScan) returning = true;
    const stage = returnScan ? 'exception' : returning && mapped ? returnLegStage(mapped.stage) : mapped?.stage;
    if (stage === 'delivered') signer = clean(scan.signoffPeople, 100);
    const memo = clean(scan.memo, 500), sentence = memoSentence(memo);
    if (stage === 'ready_for_pickup') {
      code = PICKUP_CODE.exec(memo)?.[1] ?? '';
      point = pickupPoint(memo, scan);
    }
    // The scan type picks the wording; the memo, STO's own sentence, is kept beside it. A round
    // out for delivery names its courier and their phone.
    const next = type === '发件' ? clean(scan.nextOrgName, 100) : '';
    const named = STO_ROUNDS.has(type) && !returning ? courierOf(scan) : {};
    const person = [named.courier_name, named.courier_phone].filter(Boolean).join(', ');
    const description = returnScan ? STO_RETURN_STARTED
      : (returning && mapped ? STO_RETURN_LEG[mapped.stage] : undefined)
        ?? (mapped && next ? `${mapped.wording} for ${next}` : mapped && person ? `${mapped.wording} (${person})` : mapped?.wording ?? type);
    const location = scanLocation(scan);
    // Scales along the network weigh the parcel; the newest reading is kept.
    weight = scanWeight(scan.weight) ?? weight;
    // Domestic scan clocks are China wall clocks; an unreadable one stays as text.
    const clock = clean(scan.opTime, 64);
    const parsed = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(clock) ? zonedTime(clock, 'yyyy-MM-dd HH:mm:ss', ZONE) : null;
    if (stage === 'ready_for_pickup') hours = stationHours(memo, parsed?.iso);
    events.push({ ...(parsed ? { time: parsed.iso } : clock ? { provider_time_text: clock } : {}),
      description, ...(sentence && sentence !== description ? { original_description: sentence } : {}), provider_code: type, ...(location ? { location } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}), ...(returning ? { provider_leg: 'return' } : {}) });
    if (person) [courier, round] = [named, events.at(-1)];
  }
  // Back to STO's newest-first order. An exact repeat of a scan is dropped.
  const seen = new Set<string>();
  const unique = events.reverse().filter(event => {
    const key = JSON.stringify({ ...event, original_description: undefined });
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 100);
  const latest = unique[0]!;
  // A parcel sent on from the station or the locker was not collected there, and one that moved on is with no courier.
  const current = sinceLastMove(unique);
  const waitsOrCollected = latest.stage === 'ready_for_pickup'
    || (latest.stage === 'delivered' && current.some(({ stage }) => stage === 'ready_for_pickup'));
  const status = latest.provider_leg === 'return' ? 'exception'
    : stoScan(latest.provider_code!)?.status ?? 'unknown';
  return {
    status,
    ...(latest.stage ? { current_stage: latest.stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: latest.description,
    last_update: latest.time ?? null,
    ...(latest.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    expected_delivery: null,
    ...(latest.stage === 'delivered' && /\p{L}/u.test(signer) ? { signed_by: signer } : {}),
    ...(latest.stage === 'ready_for_pickup' && code ? { pickup_code: code } : {}),
    ...(returning || !current.includes(round!) ? {} : courier),
    ...(waitsOrCollected && point ? { pickup_point: point } : {}),
    ...(latest.stage === 'ready_for_pickup' && point && hours ? { pickup_hours: hours } : {}),
    ...(weight === undefined ? {} : { weight_kg: weight }),
    timezone: ZONE,
    events: unique,
  };
}
