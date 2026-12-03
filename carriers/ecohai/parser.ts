/**
 * Ecohai's tracking page at client.ecohai.co.jp/tracking. For each number the page asks
 * `delivery.api.pickgo.cb-cloud.com/api/consumer/v1/ecohai/tracking_numbers/<number>`, which answers the parcel:
 * its number (`trackingNumber`), status (`status`) and rows, newest first (`histories`: `status`, `storeName`,
 * `processedDate`, `processedTime`). A number the service does not hold gets HTTP 404 with
 * `{"title":"not_found"}`. The page hides a delivery row older than the newest 持ち戻り (brought back) row, and drops
 * the redelivery link it shows after some rows from their text.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Ecohai';
export const ECOHAI_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// Twelve digits; spaces and hyphens are dropped.
const NUMBER = /^\d{12}$/;
// "2026-03-11", or with slashes or dots.
const DAY = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/;
// "14:20" or "14:20:05", as the page reads a row's time; any other time is shown as it is and dates the row by its day.
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
// The rows the page names: the delivery, the parcel brought back, and the redelivery link it drops from a row's text.
export const DELIVERED = 'お客様にお荷物をお届け致しました';
export const BROUGHT_BACK = '持ち戻り';
const REDELIVERY = '再配達のご依頼はこちら';
const REDELIVERY_LINK = /[（(]\s*再配達のご依頼はこちら\s*[）)]/g;

/** The stage of a row the page names: its delivery, and a parcel brought back or waiting for a redelivery request. */
export function ecohaiStage(wording: string, redelivery = false): Stage | undefined {
  if (wording === DELIVERED) return 'delivered';
  if (wording === BROUGHT_BACK || redelivery) return 'failed_attempt';
  return undefined;
}

const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const pad = (value: string) => value.padStart(2, '0');

/** An Ecohai number: twelve digits, without spaces or hyphens. */
export function normalizeEcohaiNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.normalize('NFKC').replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are twelve digits`);
  return number;
}

/** A row's wall clock, or its day when the row's time is not a clock. The service writes no zone. */
function wallClock(date: unknown, time: unknown): string {
  const day = DAY.exec(text(date, 20));
  const calendar = day ? calendarDay(Number(day[1]), Number(day[2]), Number(day[3])) : null;
  if (!calendar) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row date`);
  const clock = TIME.exec(text(time, 20));
  return clock ? `${calendar}T${pad(clock[1]!)}:${clock[2]}:${clock[3] ?? '00'}` : calendar;
}

/** The service's parcel for one number: its rows newest first, on their wall clocks. */
export function parseEcohaiReply(body: string, raw: string): CarrierResult {
  const number = normalizeEcohaiNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || !('histories' in reply || 'trackingNumber' in reply)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  // The page shows the reply's number; one that names another number is not this parcel.
  const named = text(reply.trackingNumber, 64).replace(/[\s-]+/g, '');
  if (named && named !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const rows = reply.histories ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid rows`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; wording: string; index: number }[] = [];
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const wording = text(row.status, 500);
    const redelivery = wording.includes(REDELIVERY);
    const description = redelivery ? clean(wording.replace(REDELIVERY_LINK, ''), 500) : wording;
    if (!description) continue;
    const local = wallClock(row.processedDate, row.processedTime);
    const store = text(row.storeName, 120);
    const location = store && store !== '-' ? store : '';
    const key = JSON.stringify([local, wording, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const named = ecohaiStage(description, redelivery);
    const worded = named ? { stage: named, source: 'carrier_map' } : classifyWording(description, 'in_transit');
    kept.push({ index: kept.length, wording, event: { local_time: local, description, ...(location ? { location } : {}),
      ...(worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source }) } });
  }
  // As the page does, a delivery row older than the newest row that says the parcel was brought back is left out.
  const broughtBack = kept.filter(({ wording }) => wording === BROUGHT_BACK).map(({ event }) => event.local_time!).sort().at(-1);
  const shown = broughtBack ? kept.filter(({ event, wording }) => !(wording === DELIVERED && event.local_time! < broughtBack)) : kept;
  if (!shown.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one minute keep the reply's order, which is newest first.
  const later = (a: string, b: string) => (a === b ? 0 : a > b ? -1 : 1);
  shown.sort((a, b) => later(a.event.local_time!, b.event.local_time!) || a.index - b.index);
  const events = shown.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}

/** The error a refusal stands for: not found only for the service's not-found answer. */
export function ecohaiRefusal(body: string): NotFoundError | IndeterminateError | null {
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    return null;
  }
  if (!isRecord(reply) || typeof reply.title !== 'string') return null;
  if (reply.title === 'not_found') return new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  return new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
}
