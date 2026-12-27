import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { isZtoTrackingNumber } from '../../core/detection/zto.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import { roundCourierFields, sinceLastRound } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { readAnnouncedReturn } from '../../core/status/returnLeg.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { shownZtoText, type ShownZtoText } from './relayed.js';
import { ZTO_SENT_ON_CLAUSE, ztoEnglish, ztoMove, ztoSentOn, ztoStage } from './status.js';

export const API = 'https://hdgateway.zto.com/batchGetTrace';
export const PAGE = 'https://www.zto.com/check/detail';
export const PROVIDER = 'ZTO';
export const MAX_BYTES = 1_000_000;

export function normalizeZtoNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!isZtoTrackingNumber(number)) throw new InvalidInputError(PROVIDER, 'ZTO requires a domestic waybill');
  return number;
}

const FOR_RECIPIENT: ReadonlySet<string> = new Set<Stage>(['out_for_delivery', 'ready_for_pickup', 'delivered']);

function text(value: unknown, max: number): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' || value.length > max) throw new SchemaError(PROVIDER);
  return clean(value, max);
}

/** `chinese` keeps ZTO's own Chinese label of each trace, for a reader of Chinese; its type's English otherwise. */
export function parseZto(payload: unknown, raw: string, chinese = false): CarrierResult {
  const number = normalizeZtoNumber(raw);
  if (!isRecord(payload) || typeof payload.status !== 'boolean') throw new SchemaError(PROVIDER);
  const code = text(payload.statusCode, 64);
  if (!payload.status) {
    const message = text(payload.message, 1000);
    if (/频繁|限流|too many|rate limit/i.test(message)) throw new RateLimitedError(PROVIDER);
    if (['10201', '10202'].includes(code) || /验证码|验证|登录|captcha|verification/i.test(message)) throw new ChallengeError(PROVIDER);
    throw new IndeterminateError(PROVIDER);
  }
  if (code !== 'E0000' || !isRecord(payload.result) || !Array.isArray(payload.result.items)
    || payload.result.items.length !== 1) throw new SchemaError(PROVIDER);
  const item: unknown = payload.result.items[0];
  if (!isRecord(item) || item.billCode !== number || !Array.isArray(item.traces) || item.traces.length > 500) throw new SchemaError(PROVIDER);
  if (!item.traces.length) throw new NoHistoryError(PROVIDER);
  const sentences = new Map<CarrierEvent, ShownZtoText>();
  const events: CarrierEvent[] = item.traces.map((row: unknown) => {
    if (!isRecord(row) || typeof row.traceTime !== 'number' || !Number.isSafeInteger(row.traceTime)
      || row.traceTime < Date.UTC(1990, 0, 1) || row.traceTime > Date.UTC(2100, 0, 1)) throw new SchemaError(PROVIDER);
    const time = new Date(row.traceTime).toISOString().replace('.000Z', 'Z');
    const code = text(row.traceTypeCode, 64), sentence = typeof row.traceDescText === 'string' ? shownZtoText(row.traceDescText) : undefined;
    // A row without a type or a label is the forwarder's, which ZTO copies from before it has the parcel: its
    // sentence is the scan, and the country its brackets open with the place, as the forwarder's own tracker gives them.
    if (!code && !text(row.traceTypeDesc, 200) && sentence?.description) {
      const location = text(row.traceSiteName, 200) || (/^\[(\p{Script=Han}{2,10})\]/u.exec(sentence.description)?.[1] ?? '');
      const classified = ztoStage('', sentence.description);
      return { time, description: sentence.description, ...(location ? { location } : {}),
        ...(classified ? { stage: classified.stage, stage_source: classified.source } : {}) };
    }
    if (!/^[A-Z][A-Z_]{0,63}$/.test(code)) throw new SchemaError(PROVIDER);
    // The trace type's label is the scan, or for a move what ZTO's sentence tells of it: arrived, or left for the next
    // site. The sentence, which names the courier, who signed and where the parcel waits, is kept beside it.
    const label = text(row.traceTypeDesc, 200);
    if (!label) throw new SchemaError(PROVIDER);
    // A signature whose sentence sends the parcel on is worded by that clause: the label alone says it has arrived.
    const location = text(row.traceSiteName, 200);
    const move = ztoMove(code, sentence?.description ?? '', location);
    const description = code === 'SIGNED' && ztoSentOn(sentence?.description ?? '') ? ZTO_SENT_ON_CLAUSE : move?.chinese ?? label;
    const classified = ztoStage(code, description);
    const event: CarrierEvent = { time, description: (chinese ? undefined : move?.english ?? ztoEnglish(code, description)) ?? description,
      ...(sentence?.description && sentence.description !== description ? { original_description: sentence.description } : {}),
      provider_code: code, ...(location ? { location } : {}),
      ...(classified ? { stage: classified.stage, stage_source: classified.source } : {}) };
    if (sentence) sentences.set(event, sentence);
    return event;
  });
  events.sort((a, b) => b.time!.localeCompare(a.time!));
  // 已退回 starts the way back. The scans after it are the return, whose signature is the sender's, unless a branch other than
  // the one that took the parcel in has it for the recipient.
  const tookIn = [...events].reverse().find((event) => event.provider_code === 'RECEIVED')?.location;
  readAnnouncedReturn(events, { starts: (event) => event.provider_code === 'RETURNED',
    toRecipient: (event) => Boolean(tookIn && event.location && event.location !== tookIn) && FOR_RECIPIENT.has(event.stage ?? '') });
  const newest = events[0]!;
  const current = newest.stage ? { stage: newest.stage as Stage, source: newest.stage_source! } : null;
  // A parcel that moves on or goes out again leaves its point, and a signature before that is an earlier leg's.
  // The newest sentence since then at a stage that names someone or a point.
  const told = (stage: string, key: 'signedBy' | 'pickupPoint') => sinceLastRound(events).filter((event) => event.stage === stage)
    .map((event) => sentences.get(event)?.[key]).find(Boolean);
  const signer = current?.stage === 'delivered' ? told('delivered', 'signedBy') : undefined;
  const point = current?.stage === 'delivered' || current?.stage === 'ready_for_pickup' ? told('ready_for_pickup', 'pickupPoint') : undefined;
  const receiver = typeof item.recipientName === 'string' ? clean(item.recipientName, 120) : '';
  return { status: current ? languageStageStatus(current.stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    last_status_text: newest.description!, last_update: newest.time!, expected_delivery: null,
    ...(signer ? { signed_by: signer } : {}), ...(point ? { pickup_point: point } : {}), ...(receiver ? { receiver_name: receiver } : {}),
    ...roundCourierFields(events),
    // The public PC client suppresses earlier order traces even after verification.
    events: events.slice(0, 100), history_truncated: true };
}
