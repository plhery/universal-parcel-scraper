/**
 * HUB Delivery's web tracking. The tracking page asks `podtracking.hubdelivery.com:3000/GetSearchInfo`
 * for the number as `searchfor`, which answers a result per number searched: the number as asked
 * (`searchingFor`), an `errorCode` ("0" found, "401" for a number it holds nothing for) and the
 * shipment's record. The record's fields are named as the page's cells, in brackets: the ship date
 * (`[DATE_SHIPPED]`), the scheduled day and window (`[DATE_SCHEDULED]`, `[DATE_SCHEDULED_TIME]`), the
 * status (`[Status_Service]`), the completion's day and time (`[DATE_DELIVERED]`, `[POD_RECTIME]`) and
 * when the record changed (`[MODIFICATION_TIMESTAMP]`). The page draws `[SH_NAME]` under "Shipped From",
 * `[CN_NAME]`, `[CN_ADDRESS]`, `[CN_CITY]`, `[CN_STATE]` and `[CN_ZIP]` under "Ship To", `[POD_RECBY]` as the
 * receipt and `[BOL_LBS]` as the bill's pounds. The shipper's address, references, notes and the signature
 * are left out.
 *
 * The record has no scan history and its times carry no zone: each is kept as a wall clock, a day alone
 * when it has no time. The tracker's image route reads a ship date as month, day and year.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, PlannedEvent } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'HUB Delivery';
// A shipment's record is a few kilobytes.
export const HUB_MAX_BYTES = 256 * 1024;
const MAX_RESULTS = 20;
// HUB publishes no layout for its package ids, PRO numbers and bills of lading: 4 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
const FOUND = '0';
const NOT_FOUND = '401';
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha|awswaf|access denied/i;
// "03/11/2026" or "3/11/26", as a US system writes a day, with an optional time of day.
const US_DAY = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?)?$/i;
// "2026-03-11", with an optional time of day.
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
// "14:35:00", "1435" or "2:35 PM".
const TIME = /^(\d{1,2}):?(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i;

/** The status is free text without codes: the shared rules stage it. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A HUB Delivery number, upper case and without spaces. */
export function normalizeHubNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

/** A field the page fills a cell with: text, or empty when the record leaves it empty. */
function field(record: Record<string, unknown>, key: string, max: number): string {
  const value = record[`[${key}]`];
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return clean(value, max);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid ${key}`);
}

/** Who sent it, who receives it and where, its weight, and who took it once delivered. */
function partiesOf(record: Record<string, unknown>, delivered: boolean): Partial<CarrierResult> {
  const shown = (key: string, max: number) => cleanScalar(record[`[${key}]`], max);
  const sender = shown('SH_NAME', 160);
  const receiver = shown('CN_NAME', 160);
  const region = [shown('CN_STATE', 40), shown('CN_ZIP', 20)].filter(Boolean).join(' ');
  const town = [shown('CN_CITY', 80), region].filter(Boolean).join(', ');
  const address = [shown('CN_ADDRESS', 200), town].filter(Boolean).join('\n');
  const pounds = shown('BOL_LBS', 20);
  const weight = /^\d{1,6}(?:\.\d{1,3})?$/.test(pounds) ? Math.round(Number(pounds) * 0.45359237 * 100) / 100 : 0;
  const signer = delivered ? shown('POD_RECBY', 160) : '';
  return {
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(weight > 0 ? { weight_kg: weight } : {}),
    ...(signer ? { signed_by: signer } : {}),
  };
}

const year = (text: string) => (text.length === 2 ? 2000 + Number(text) : Number(text));

/** A wall clock from its parts, checked as a real day and time; null when it is not one. */
function wallClock(y: number, m: number, d: number, hour?: string, minute?: string, second?: string, half?: string): string | null {
  const day = y >= 2000 && y <= 2100 ? calendarDay(y, m, d) : null;
  if (!day || hour === undefined) return day;
  let h = Number(hour);
  if (half) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (half.toUpperCase() === 'PM' ? 12 : 0);
  }
  if (h > 23 || Number(minute) > 59 || Number(second ?? 0) > 59) return null;
  return `${day}T${String(h).padStart(2, '0')}:${minute}:${second ?? '00'}`;
}

/** A day, `YYYY-MM-DD`, or a wall clock when it also gives a time; null when empty, and a changed reply otherwise. */
function clock(text: string, time = ''): string | null {
  if (!text) return null;
  let match = US_DAY.exec(text);
  let read: string | null = null;
  if (match) read = wallClock(year(match[3]!), Number(match[1]), Number(match[2]), match[4], match[5], match[6], match[7]);
  else if ((match = ISO_DAY.exec(text))) read = wallClock(Number(match[1]), Number(match[2]), Number(match[3]), match[4], match[5], match[6]);
  if (!read) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid date`);
  if (!time || read.includes('T')) return read;
  const at = TIME.exec(time);
  const [y, m, d] = read.split('-').map(Number) as [number, number, number];
  const timed = at ? wallClock(y, m, d, at[1], at[2], at[3], at[4]) : null;
  if (!timed) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  return timed;
}

/** The search's result for the number, as the page lists one per number searched. */
function resultFor(body: string, number: string): Record<string, unknown> {
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || !Array.isArray(reply.Results) || reply.Results.length > MAX_RESULTS || !reply.Results.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  const result = reply.Results.find((candidate) => typeof candidate.searchingFor === 'string' && squeeze(candidate.searchingFor) === number);
  if (!result) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the number`);
  return result;
}

/**
 * The record for one number: its ship date, and its status at its completion or, before one, when the
 * record last changed, newest first; the scheduled delivery as a planned step until the completion.
 */
export function parseHubReply(body: string, raw: string, now = Date.now()): CarrierResult {
  const number = normalizeHubNumber(raw);
  const result = resultFor(body, number);
  const code = typeof result.errorCode === 'string' || typeof result.errorCode === 'number' ? String(result.errorCode) : '';
  if (code === NOT_FOUND) throw new NotFoundError(PROVIDER);
  if (code !== FOUND) throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the number up`);
  if (!Array.isArray(result.records) || !isRecord(result.records[0])) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid record`);
  // The page shows the first record the search found, as does the adapter.
  const record = result.records[0];

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
  const events: CarrierEvent[] = [];
  const shipped = clock(field(record, 'DATE_SHIPPED', 40));
  if (shipped && shipped.slice(0, 10) <= today) events.push({ local_time: shipped, description: 'Shipped', stage: 'accepted', stage_source: 'carrier_map' });
  const status = field(record, 'Status_Service', 200);
  const completed = clock(field(record, 'DATE_DELIVERED', 40), field(record, 'POD_RECTIME', 20));
  const worded = status ? classifyWording(status, 'in_transit') : null;
  const staged = worded && worded.source !== 'none' ? worded : null;
  if (completed) {
    // A completion, which the page shows with its receipt and signature, is the delivery unless the status says otherwise.
    events.push({ local_time: completed, description: status || 'Completed',
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : { stage: 'delivered', stage_source: 'carrier_map' }) });
  } else if (status) {
    const updated = clock(field(record, 'MODIFICATION_TIMESTAMP', 40));
    if (updated) events.push({ local_time: updated, description: status, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  const scheduled = completed ? null : clock(field(record, 'DATE_SCHEDULED', 40));
  const window = field(record, 'DATE_SCHEDULED_TIME', 60);
  const planned: PlannedEvent[] = scheduled
    ? [{ local_time: scheduled, description: window ? `Delivery scheduled, ${window}` : 'Delivery scheduled', stage: 'delivered' }]
    : [];
  if (!events.length) {
    throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the shipment without a status`, { reason: 'listed', plannedEvents: planned });
  }

  // Newest first; the status before the ship date on one day.
  const order = events.map((event, index) => ({ event, index }))
    .sort((a, b) => (a.event.local_time! < b.event.local_time! ? 1 : a.event.local_time! > b.event.local_time! ? -1 : b.index - a.index))
    .map(({ event }) => event);
  const latest = order[0]!;
  const lead = leadingScan(order, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...partiesOf(record, stage === 'delivered'),
    ...(planned.length ? { planned_events: planned } : {}),
    events: order,
  };
}
