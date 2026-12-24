
import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError, UpstreamHttpError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { isDayAhead, openSlot, windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { firstOccurrence } from '../../core/time/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { yamatoReturns, yamatoStatus } from './status.js';

const PROVIDER = 'Yamato Transport';
const ENDPOINT = 'https://toi.kuronekoyamato.co.jp/cgi-bin/tneko';
const ZONE = 'Asia/Tokyo';

export function normalizeYamatoNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^\d{12}$/.test(number)) {
    throw new InvalidInputError(PROVIDER, 'Yamato requires a 12-digit tracking number');
  }
  return number;
}

interface ScanDate { raw: string; year?: number; month: number; day: number; hour?: number; minute?: number }

function scanDate(raw: string): ScanDate {
  // A shipper's instruction (出荷指示) is dated by its day alone.
  const match = /^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日(?: (\d{2}):(\d{2}))?$/.exec(raw);
  if (!match) throw new SchemaError(PROVIDER, 'Yamato returned an invalid event date');
  const [, year, month, day, hour, minute] = match;
  const date = { raw, ...(year ? { year: Number(year) } : {}), month: Number(month), day: Number(day),
    ...(hour ? { hour: Number(hour), minute: Number(minute) } : {}) };
  // A leap year validates month/day when the carrier leaves the year out.
  if (!wall(date, date.year ?? 2000).isValid) throw new SchemaError(PROVIDER, 'Yamato returned an invalid event date');
  return date;
}

function wall(date: ScanDate, year: number): DateTime {
  return firstOccurrence(DateTime.fromObject({ year, month: date.month, day: date.day, hour: date.hour ?? 0,
    minute: date.minute ?? 0 }, { zone: ZONE }));
}

// A leap day needs up to four years back.
const YEARS_BACK = 4;

/** A scan date in its latest year that keeps it no later than `bound`, Japan's wall clock. */
function yearBefore(date: ScanDate, bound: DateTime): DateTime | null {
  for (let year = bound.year; year >= bound.year - YEARS_BACK; year -= 1) {
    const at = wall(date, year);
    if (at.isValid && at <= bound) return at;
  }
  return null;
}

function eventTime(date: ScanDate, at: DateTime): Pick<CarrierEvent, 'time' | 'local_time'> {
  return date.hour === undefined ? { local_time: at.toISODate()! } : { time: at.toUTC().toISO({ suppressMilliseconds: true })! };
}

/** The summary's planned day and slot, "12/23" or "09/30 14:00-16:00", in the year that puts the day nearest `near`. */
function plannedDelivery(text: string, near: DateTime): WindowEstimate | null {
  const match = /^(\d{1,2})\/(\d{1,2})(?!\d)(?:\D+(\d{1,2}:\d{2})\D+(\d{1,2}:\d{2}))?/.exec(text);
  if (!match) return null;
  const distance = (day: DateTime) => Math.abs(day.diff(near).toMillis());
  const date = { raw: text, month: Number(match[1]), day: Number(match[2]) };
  const day = [-1, 0, 1].map((years) => wall(date, near.year + years))
    .filter((candidate) => candidate.isValid).sort((a, b) => distance(a) - distance(b))[0]?.toISODate();
  if (!day) return null;
  const end = (clock: string | undefined) => clock ? `${day} ${clock.padStart(5, '0')}` : day;
  return windowEstimate(end(match[3]), end(match[4]));
}

/** The label of a delivery into the recipient's delivery box, which stands for where the parcel is. */
const LEFT_IN = /^配達完了（(宅配ボックス)）$/;

export function parse(html: string, trackingNumber: string, now = Date.now()): CarrierResult {
  const number = normalizeYamatoNumber(trackingNumber);
  const $ = load(html);
  if (/captcha|verify.*human|just a moment/i.test($('title').text())
    || $('.g-recaptcha, .h-captcha, input[name="captcha"]').length) throw new ChallengeError(PROVIDER);
  $('script, style, noscript').remove();
  const blocks = $('.parts-tracking-invoice-block');
  if (blocks.length !== 1) throw new SchemaError(PROVIDER, 'Yamato returned missing or ambiguous shipment details');
  const block = blocks.first();
  const headings = block.find('.tracking-invoice-block-title');
  const heading = /^1件目：([\d-]+)$/.exec(clean(headings.text()));
  if (headings.length !== 1 || !heading || normalizeTrackingNumber(heading[1]!) !== number) {
    throw new SchemaError(PROVIDER, 'Yamato returned a different shipment');
  }
  const summary = block.find('.tracking-invoice-block-state-title');
  const wording = clean(summary.text());
  if (summary.length !== 1 || !wording) throw new SchemaError(PROVIDER, 'Yamato returned no current shipment state');
  const history = block.find('.tracking-invoice-block-detail > ol');
  const rows = history.children('li');
  if (['伝票番号未登録', '伝票番号誤り'].includes(wording)) {
    if (rows.length) throw new SchemaError(PROVIDER, 'Yamato returned history alongside a missing-shipment state');
    throw new NotFoundError(PROVIDER);
  }
  // A number of a service the page does not track (クロネコゆうメール): its range is
  // Yamato's, but nothing says such a parcel exists.
  if (wording === '問い合わせ対象外') {
    if (rows.length) throw new SchemaError(PROVIDER, 'Yamato returned history alongside an untracked-service state');
    throw new IndeterminateError(PROVIDER, 'Yamato’s inquiry page does not track the service this number belongs to',
      { reason: 'unsupported_service' });
  }
  if (history.length !== 1 || !rows.length || rows.length > 1000) {
    throw new SchemaError(PROVIDER, 'Yamato returned missing or excessive shipment history');
  }
  const events: CarrierEvent[] = [];
  const dates: ScanDate[] = [];
  const seen = new Set<string>();
  let returning = false;
  rows.each((_, row) => {
    const item = $(row);
    const labels = item.children('.item');
    const stamps = item.children('.date');
    const places = item.children('.name');
    const description = clean(labels.text());
    if (labels.length !== 1 || stamps.length !== 1 || places.length !== 1 || !description) {
      throw new SchemaError(PROVIDER, 'Yamato returned an incomplete history row');
    }
    const location = clean(places.text());
    const mapped = yamatoStatus(description);
    if (yamatoReturns(description)) returning = true;
    const stage = returning && mapped ? returnLegStage(mapped.stage) : mapped?.stage;
    const date = scanDate(clean(stamps.text()));
    const event: CarrierEvent = { description, provider_time_text: date.raw,
      ...(location ? { location } : {}), ...(stage ? { stage } : {}), ...(returning ? { provider_leg: 'return' } : {}) };
    const key = JSON.stringify(event);
    if (!seen.has(key)) { seen.add(key); events.push(event); dates.push(date); }
  });
  // The official detail list is chronological, including request-only records.
  // Sorting yearless dates could incorrectly reorder a New Year crossing.
  events.reverse();
  dates.reverse();
  // The portal usually leaves the year out. The newest scan is read in the latest year that keeps it no later than the
  // day after the read, and each older one no later than a day after the scan that follows it, so a history across New
  // Year keeps its order and two rows a few minutes out of order stay in one year.
  let bound: DateTime = DateTime.fromMillis(now, { zone: ZONE }).plus({ days: 1 }).endOf('day');
  dates.forEach((date, index) => {
    const at = date.year === undefined ? yearBefore(date, bound) : wall(date, date.year);
    if (!at?.isValid) return;
    Object.assign(events[index]!, eventTime(date, at));
    bound = (date.hour === undefined ? at.endOf('day') : at).plus({ days: 1 });
  });
  const mappedCurrent = yamatoStatus(wording);
  if (yamatoReturns(wording)) returning = true;
  // The summary's product name is the Yamato service the parcel travels under (宅急便, ネコポス).
  const detail = (label: RegExp): string => {
    const lines = block.find('.tracking-invoice-block-summary li').filter((_, row) => label.test(clean($(row).children('.item').text())));
    return lines.length === 1 ? clean(lines.children('.data').text().normalize('NFKC'), 80) : '';
  };
  const service = detail(/^商品名[：:]?$/);
  const current = returning && mappedCurrent ? { status: 'exception' as const, stage: returnLegStage(mappedCurrent.stage) } : mappedCurrent;
  // The page keeps the planned day after the delivery, after the parcel is sent back and after a round that missed it.
  const window = returning || current?.stage === 'delivered' || current?.stage === 'returned' ? null
    : plannedDelivery(detail(/^お届け予定日時[：:]?$/), DateTime.fromMillis(now, { zone: ZONE }));
  const wallOf = ({ time, local_time }: CarrierEvent) => (time ? DateTime.fromISO(time).setZone(ZONE).toFormat('yyyy-MM-dd HH:mm') : local_time);
  // A round booked again after the missed one can be the same day's.
  const booked = events.findIndex(({ description }) => description === '依頼受付（再配達）');
  const since = booked < 0 ? events : events.slice(0, booked + 1);
  const planned = window?.expected_delivery && isDayAhead(window.expected_delivery, [{ ...events[0], ...(current ? { stage: current.stage } : {}) }, ...since], wallOf)
    ? { ...window, expected_delivery: openSlot(window.expected_delivery, wallOf(events[0]!) ?? '') } : null;
  const box = current?.stage === 'delivered' ? LEFT_IN.exec(wording)?.[1] : undefined;
  return { status: current?.status ?? 'unknown', ...(current ? { current_stage: current.stage } : {}),
    last_status_text: wording, last_update: events[0]?.time ?? null,
    ...(current?.stage === 'delivered' && events[0]?.stage === 'delivered' && events[0].time ? { delivered_at: events[0].time } : {}),
    ...(box ? { delivery_note: box } : {}),
    ...planned, ...(service ? { service_name: service } : {}), timezone: ZONE, events: events.slice(0, 100) };
}

export class YamatoTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; timeoutMs?: number; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeYamatoNumber(raw);
    const budgetMs = context.budgetMs ?? this.options.timeoutMs ?? 15_000;
    if (!Number.isFinite(budgetMs) || budgetMs <= 0) throw new TypeError('Yamato timeout must be positive');
    context.signal?.throwIfAborted();
    try {
      const { bytes } = await fetchBounded(ENDPOINT, { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': userAgentOf(this.options.userAgent) },
        body: new URLSearchParams({ number00: '1', number01: number }) }, {
        provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(budgetMs)), maxBytes: 1_000_000,
        fetcher: (input, init) => (this.options.fetcher ?? fetch)(input, { ...init,
          signal: AbortSignal.any([...(context.signal ? [context.signal] : []), ...(init?.signal ? [init.signal] : [])]) }),
      });
      context.signal?.throwIfAborted();
      return parse(decodeText(bytes), number);
    } catch (error) {
      if (error instanceof UpstreamHttpError && [404, 410].includes(error.status)) {
        throw new TransportError(PROVIDER, 'Yamato tracking endpoint is unavailable', { cause: error });
      }
      throw error;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new YamatoTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  return {
    id: 'yamato', steps: ['direct'],
    track: (input, context) => tracker.fetch(input.number, context),
    // A parcel the page holds lists its scans; one it does not hold is named missing.
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeYamatoNumber(number))),
  };
};
