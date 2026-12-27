import { DateTime } from 'luxon';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { relayedFields } from '../../core/result/relayed.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { readAnnouncedReturn } from '../../core/status/returnLeg.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { depponStage, goesBackRenumbered, startsDepponReturn, statusMap } from './status.js';

export const PROVIDER = 'Deppon';
export const DEPPON_MAX_BYTES = 1_000_000;

/** The whole identifier the official request builder accepts, without claiming carrier ownership. */
export function normalizeDepponNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!/^[A-Z0-9]{8,20}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Deppon requires an eight- to twenty-character waybill');
  return number;
}

function text(row: Record<string, unknown>, key: string, max = 500): string {
  if (row[key] === undefined || row[key] === null) return '';
  if (typeof row[key] !== 'string') throw new SchemaError(PROVIDER, `Deppon returned an invalid ${key}`);
  return clean(row[key], max);
}

/** Failure envelopes also carry HTTP 200. Only the tracker's explicit absence is not found. */
export function depponFailure(payload: Record<string, unknown>): never {
  const message = text(payload, 'message');
  if (/频繁|限流|too many|rate limit/i.test(message)) throw new RateLimitedError(PROVIDER);
  if (/验证码|校验|验证|登录|captcha|verify|verification|login/i.test(message)) throw new ChallengeError(PROVIDER, 'Deppon refused verification');
  if (['fail', 'FAIL'].includes(String(payload.status)) && payload.result === null
    && message === '运单轨迹不存在，请检查运单号是否正确') throw new NotFoundError(PROVIDER);
  throw new IndeterminateError(PROVIDER, 'Deppon could not answer the tracking request');
}

function clock(value: unknown): { time: string } | { local_time: string } {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= Date.UTC(1990, 0, 1) && value <= Date.UTC(2100, 0, 1)) {
    return { time: new Date(value).toISOString().replace('.000Z', 'Z') };
  }
  if (typeof value === 'string') {
    const instant = explicitOffsetTime(value);
    if (instant) return { time: instant.iso };
    const local = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(' ', 'T') : '';
    const parsed = DateTime.fromISO(local, { zone: 'UTC' });
    if (local && parsed.isValid && parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") === local) return { local_time: local };
  }
  throw new SchemaError(PROVIDER, 'Deppon returned an invalid scan clock');
}

/** Whether the newest scan was made after the day of the forecast, by the wall clocks Deppon writes both on. */
const passed = (forecast: ReturnType<typeof clock>, newest: CarrierEvent): boolean =>
  'local_time' in forecast && !!newest.local_time && newest.local_time.slice(0, 10) > forecast.local_time.slice(0, 10);

/** A sentence without who signed, the recipient or a phone, for the wording rules that stage a scan whose code does not. */
function stageWords(sentence: string): string {
  return sentence.split(/签收人[：:]|收件人[：:]|联系电话[：:]/)[0]!.replace(/1[3-9]\d{9}/g, '').trim();
}

// A phone's label with no number after it, in brackets or after a comma: "（电话:）", "，电话：".
const EMPTY_PHONE = /[（(](?:联系|部门)?电话\s*[:：]\s*[）)]|[，,]\s*(?:联系|部门)?电话\s*[:：]\s*(?=[，,。；;]|$)/gu;
// Who signed for the parcel: "签收人：<name>", "此件已由本人签收" (the recipient in person).
const SIGNER = [/签收人[：:]\s*([^，,。；;（()）【】]{1,60})/u, /此件已由([^，,。；;]{1,40}?)签收/u];
const RECIPIENT = /收件人[：:]\s*([^，,。；;（()）【】]{1,60})/u;
// Who is on the round and their phone, in the tracker's own sentences: "快件交给<name>（电话:<phone>），…为您派送",
// "快递员<staff number>+<name>已电话联系收货人…呼叫快递员（电话:<phone>）" and "派件员：<name>，电话：<phone>". The phones of
// the branch and of its manager come after them, under labels of their own.
const COURIER = [
  /快件交给([^，,。；;（()）【】\d]{1,40})(?:[（(]电话\s*[:：]\s*(\+?\d[\d-]{5,19})[）)])?[，,][^，,。]{0,20}为您派送/u,
  /快递员\d+\+([^，,。；;（()）【】\d]{1,40}?)已电话联系(?:.*?呼叫快递员[（(]电话\s*[:：]\s*(\+?\d[\d-]{5,19})[）)])?/u,
  /(?:快递员|派件员)\s*[:：]\s*([^，,。；;（()）【】\d]{1,40})(?:[，,]\s*(?:联系)?电话\s*[:：]\s*(\+?\d[\d-]{5,19}))?/u,
];
// Where a delivery left the parcel, with a "signed for" after it or not: "经收货人同意，此件放置在<place>签收", and for a place
// off Deppon's list "此件放置在其他签收(<place>)".
const LEFT_AT = /经收货人同意[，,]\s*此件放置在\s*(?:其[他它](?:签收)?\s*[（(]\s*([^（()）]{1,60})[）)]|([^，,。；;（()）【】]{1,60}))/u;
/** Where a delivery's sentence says the parcel was left; nothing for a place it only calls another. */
function leftAt(sentence: string): string {
  const [, other, place] = LEFT_AT.exec(sentence) ?? [];
  const spot = (other ?? place ?? '').replace(/(?:已|正常)?签收\s*$/u, '').trim();
  return /^其[他它]$/u.test(spot) ? '' : spot;
}
/** A name with a letter in it; a signature mark alone ("已签收") names nobody. */
const named = (value: unknown): string => {
  const name = clean(value, 120);
  return /\p{L}/u.test(name) && !/^(?:已|正常)?签收$/u.test(name) ? name : '';
};
/** The person on the round a sentence names, and the phone it gives for them. */
function courierIn(sentence: string): Pick<CarrierResult, 'courier_name' | 'courier_phone'> | undefined {
  const [, name, phone] = COURIER.map(pattern => pattern.exec(sentence)).find(found => named(found?.[1])) ?? [];
  return name ? { courier_name: named(name), ...(phone ? { courier_phone: phone } : {}) } : undefined;
}
/** The recipient's name or address on the shipment, left out unless it is text. */
const recipientField = (value: unknown, max: number): string => (typeof value === 'string' ? clean(value, max) : '');

// Another carrier's waybill at the end of a row it moved the parcel in: "承运物流单号：JDV…".
const CARRIED_UNDER = /承运物流单号\s*[:：]\s*([A-Z0-9]{8,30})/iu;
/** The carrier that delivers under the waybill the newest such row names, when that carrier's own rules claim it whole. */
function handoff(sentences: string[], number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const waybill = sentences.map(sentence => CARRIED_UNDER.exec(sentence)?.[1]?.toUpperCase()).find(Boolean);
  if (!waybill || waybill === number) return {};
  const match = detectCarrierMatch(waybill);
  return match.confidence === 'high' && !['unknown', 'deppon'].includes(match.carrier)
    ? { delivery_carrier: match.carrier, delivery_tracking_number: waybill } : {};
}

/**
 * The site a row was scanned at: its branch or hub without Deppon's letter before it ("【H】惠州转运场"), less a line's internal
 * name ("M-深圳-JD香港2"), or the town the lorry passes.
 */
function site(row: Record<string, unknown>, sentence: string): string {
  const name = text(row, 'orgName', 120).replace(/^【[A-Z]】/, '');
  return /^[A-Z]-/.test(name) ? '' : name || /^快件途经(\p{Script=Han}{2,20})$/u.exec(sentence)?.[1] || '';
}

/** A queryNewTrack reply after accepted verification, for exactly the requested waybill. */
export function parseDeppon(payload: unknown, raw: string): CarrierResult {
  const number = normalizeDepponNumber(raw);
  if (!isRecord(payload) || !['success', 'SUCCESS', 'fail', 'FAIL', 0].includes(payload.status as string | number)) {
    throw new SchemaError(PROVIDER, 'Deppon returned an invalid tracking envelope');
  }
  if (!['success', 'SUCCESS', 0].includes(payload.status as string | number)) depponFailure(payload);
  const shipment = payload.result;
  if (!isRecord(shipment)) throw new SchemaError(PROVIDER, 'Deppon returned no shipment');
  if (text(shipment, 'billNo', 64).toUpperCase() !== number) throw new IndeterminateError(PROVIDER, 'Deppon answered for another waybill');
  if (!Array.isArray(shipment.tracks) || shipment.tracks.length > 500) throw new SchemaError(PROVIDER, 'Deppon returned an invalid history');
  let forecast: ReturnType<typeof clock> | undefined;
  const events: CarrierEvent[] = shipment.tracks.flatMap((row: unknown) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Deppon returned an invalid scan');
    const code = text(row, 'opreateType', 64);
    if (code && !/^[A-Z][A-Z_]{0,63}$/.test(code)) throw new SchemaError(PROVIDER, 'Deppon returned an invalid operation type');
    // ESTIMATED_SIGNED is the tracker's forecast ("预计…前送达", delivered before a time), listed first on the
    // forecast's own clock: the parcel's estimate, not a scan.
    if (code === 'ESTIMATED_SIGNED') { forecast ??= clock(row.operateTime); return []; }
    const description = text(row, 'contentNoLinkLabel').replace(EMPTY_PHONE, '');
    if (!description) throw new SchemaError(PROVIDER, 'Deppon returned a scan without wording');
    const classified = depponStage(code, stageWords(description));
    const location = site(row, description);
    return [{ ...clock(row.operateTime), description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(classified ? { stage: classified.stage, stage_source: classified.source } : {}),
      ...(goesBackRenumbered(code, description) ? { return_state: 'under_way' as const } : {}) }];
  });
  // A forecast alone is a waybill Deppon knows without a scan yet.
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, forecast ? { reason: 'listed' } : undefined);
  // queryNewTrack lists newest first. Its equal clocks retain the server's order.
  const newest = events[0]!;
  // The scans after a refused parcel is sent back are the way back. The sender's signature has a type of its own, so
  // the recipient's shows that the parcel reached them after all.
  const goingBack = readAnnouncedReturn(events, { starts: event => startsDepponReturn(event.provider_code, event.description!),
    toRecipient: event => event.stage === 'delivered' });
  // A newest scan without a stage leaves the parcel where its last staged one had it.
  const current = leadingScan(events, statusMap);
  const stage = current?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? SIGNER.map(pattern => named(pattern.exec(current!.description!)?.[1])).find(Boolean) : undefined;
  const spot = stage === 'delivered' ? leftAt(current!.description!) : '';
  // The station that holds the parcel, "快件已暂存至<station>，…", or that it was collected from, and its code while it waits.
  const { pickup_point, pickup_code } = relayedFields(events, stage);
  const receiver = recipientField(shipment.receiverName, 120) || events.map(event => named(RECIPIENT.exec(event.description!)?.[1])).find(Boolean);
  const address = recipientField(shipment.receiverAddress, 300);
  return { status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source! } : {}),
    last_status_text: newest.description!, last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    ...(stage === 'delivered' && current!.time ? { delivered_at: current!.time } : {}),
    // The tracker keeps its forecast on a cancelled order, on one that waits at a station and under the scans of later days.
    expected_delivery: forecast && !goingBack && !['delivered', 'returned', 'ready_for_pickup'].includes(stage ?? '') && newest.provider_code !== 'ORDER_CANCEL'
      && !passed(forecast, newest) ? 'time' in forecast ? forecast.time : forecast.local_time.slice(0, 10) : null,
    ...handoff(events.map(event => event.description!), number),
    ...(signer ? { signed_by: signer } : {}), ...(receiver ? { receiver_name: receiver } : {}), ...(address ? { receiver_address: address } : {}),
    ...events.map(event => courierIn(event.description!)).find(Boolean), ...(spot ? { delivery_note: spot } : {}),
    ...(pickup_point && !goingBack ? { pickup_point } : {}), ...(pickup_code && !goingBack ? { pickup_code } : {}),
    events: events.slice(0, 100), ...(events.length > 100 ? { history_truncated: true } : {}) };
}
