/**
 * ADEx's tracker. Its tracking page at adex.al/gjurmo/ gives every visitor the same WordPress
 * nonce in `adex_backend_call.security`, and its script posts `action=adex_backend_call`, the codes
 * as `pod_codes[]` and that nonce to the site's `admin-ajax.php` twice: `job=adex_verify_pod_ids`,
 * which answers `success` and a message, then `job=adex_get_order_history`, which answers `success`
 * and `data`, a row per step of every code's history, newest first: the code (`podId`), the time
 * (`dateCreated`), the agency (`agencyName`), the wording (`description`), the status code
 * (`statusName`) and the delivery estimate. A code the tracker does not hold gets no rows.
 *
 * The page shows a step's time as it comes, so a time without an offset is a wall clock.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'ADEx';
// The tracking page is about 150 kB; a history a few kilobytes.
export const ADEX_MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
// ADEx publishes no layout for its POD codes: 4 to 40 letters, digits and dashes, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{2,38}[A-Z0-9]$/;
// The page's settings for its script, in a `var adex_backend_call = {...};` line.
const SETTINGS = /var adex_backend_call\s*=\s*(\{[^;<]{1,2000}\});/;
const NONCE = /^[a-f0-9]{10}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * The status codes the page's script translates, which stage a step. A recipient's refusal and a
 * payment move nothing the history's wording does not show; the others name a stage outright.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['CREATED', 'registered'],
  ['CONFIRMED', 'registered'],
  ['PICKED_UP', 'accepted'],
  ['ACCEPTED_IN_AGENCY', 'accepted'],
  ['IN_AGENCY', 'in_transit'],
  ['DISPATCHED', 'in_transit'],
  ['IN_TRANSIT', 'in_transit'],
  ['IN_COURIER', 'out_for_delivery'],
  ['DELIVERED', 'delivered'],
  ['REJECTED', 'exception'],
]);

/** The stage ADEx's status code gives a step, `PAID` and unknown codes none. */
export function adexCodeStage(code: string): Stage | undefined {
  return CODES.get(code.toUpperCase());
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? adexCodeStage(code) : undefined),
  gaps: [{ code: 'PAID', note: 'The cash on delivery was paid; the history moves on with its delivery.' }],
};

const text = (value: unknown, max: number) => (typeof value === 'string' || typeof value === 'number' ? clean(String(value), max) : '');

/** An ADEx POD code, in capitals and without spaces, as the page sends it. */
export function normalizeAdexNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} POD codes are 4 to 40 letters, digits and dashes`);
  return number;
}

/** The nonce the tracking page gives its script, the same for every visitor. */
export function readAdexNonce(html: string): string {
  const match = SETTINGS.exec(html);
  let settings: unknown;
  try {
    settings = match ? JSON.parse(match[1]!) : null;
  } catch {
    settings = null;
  }
  const nonce = isRecord(settings) && typeof settings.security === 'string' ? settings.security : '';
  if (!NONCE.test(nonce)) throw new SchemaError(PROVIDER, `${PROVIDER} tracking page changed`);
  return nonce;
}

function envelope(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload) || typeof payload.success !== 'boolean') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid envelope`);
  return payload;
}

/** The answer to the codes' check: the page stops on a refusal, which says nothing about the parcel. */
export function readAdexCheck(payload: unknown): void {
  if (!envelope(payload).success) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not accept the code for tracking`);
}

/** A step's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (year < 2000 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
  }
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return { local_time: wall };
  const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

/** The rows for one code of the history's answer: its steps newest first, staged by their status code, else their wording. */
export function parseAdexHistory(payload: unknown, raw: string): CarrierResult {
  const number = normalizeAdexNumber(raw);
  const reply = envelope(payload);
  // The page words a refusal as a code it did not find, as it words a failed request: neither says the code is unknown.
  if (!reply.success) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  if (!Array.isArray(reply.data) || reply.data.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  if (!reply.data.length) throw new NotFoundError(PROVIDER);
  const rows = reply.data.filter((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step`);
    return normalizeTrackingNumber(text(row.podId, 64)).toUpperCase() === number;
  }) as Record<string, unknown>[];
  if (!rows.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another code`);

  const seen = new Set<string>();
  const steps: { event: CarrierEvent; key: string; index: number }[] = [];
  rows.forEach((row, index) => {
    const description = text(row.description, 300);
    const code = text(row.statusName, 40).toUpperCase();
    if (!description && !code) throw new SchemaError(PROVIDER, `${PROVIDER} returned a step without wording`);
    const when = readClock(row.dateCreated);
    const location = text(row.agencyName, 120);
    const key = JSON.stringify([when, code, description, location]);
    if (seen.has(key)) return;
    seen.add(key);
    const mapped = code ? adexCodeStage(code) : undefined;
    const worded = mapped || !description ? null : classifyWording(description, 'in_transit');
    steps.push({ key: when.time ?? when.local_time!, index, event: {
      ...when, description: description || code, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(mapped ? { stage: mapped, stage_source: 'carrier_map' } : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}),
    } });
  });
  if (!steps.length) throw new NoHistoryError(PROVIDER);

  // Newest first, as the reply lists them: steps whose clocks compare are sorted by them, equal clocks
  // keeping the reply's order; wall clocks and instants mixed keep the reply's order alone.
  if (steps.every(({ event }) => event.time) || steps.every(({ event }) => event.local_time)) {
    steps.sort((left, right) => (left.key < right.key ? 1 : left.key > right.key ? -1 : left.index - right.index));
  }
  const events = steps.map(({ event }) => event);
  const newest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const delivered = stage === 'delivered' ? lead : undefined;
  // No reply has shown how the tracker writes its estimate, so it is only named, from the newest step that has one.
  const estimate = stage === 'delivered' || stage === 'returned' ? undefined
    : rows.find((row) => row.estimatedDeliveryFrom || row.estimatedDeliveryTo || row.estimatedDeliveryText);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    ...(delivered?.time ? { delivered_at: delivered.time } : {}),
    expected_delivery: null,
    ...unreadEstimates({ estimatedDeliveryFrom: estimate?.estimatedDeliveryFrom, estimatedDeliveryTo: estimate?.estimatedDeliveryTo,
      estimatedDeliveryText: estimate?.estimatedDeliveryText }),
    events,
  };
}
