/**
 * Svuum's tracker, its tenant `svm` of FarEye's tracking page at live.svuum.com. The page asks
 * `/track-referenceNo/get_status_multiple` with the company code, the number (`referenceNumber`), the delivery
 * process (`processMasterIds`) and `onlyLatest`, and gets a list of the deliveries it holds: each with its number
 * (`referenceNumber`), the order's details (`processDataList`, labelled by `processTrackAttributeDtoList`) and its
 * statuses (`processTimeLineLogsList`), newest first, each with its wording (`status`), its code (`statusCode`),
 * its time (`statusTime`) and remarks. A delivery found by another of its details has another number. A number it
 * holds nothing for gets an empty list; the page then shows "No Tracking Status Found".
 *
 * Svuum's tracker writes a status's time as "Oct-21-2026 10:22 AM" on the company's clock, and the page shows it
 * as it comes, so it is a wall clock. The layout FarEye writes for E24, "2026-08-04 14:28:57", reads too.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, svuumStage } from './status.js';

export const PROVIDER = 'Svuum';
export const SVUUM_MAX_BYTES = 512 * 1024;
const MAX_DELIVERIES = 50;
const MAX_EVENTS = 300;
// Shops give their own order numbers: 4 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,40}$/;
// "2026-08-04 14:28:57", seconds optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
// "Oct-21-2026 10:22 AM".
const MERIDIEM_CLOCK = /^([A-Z][a-z]{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2}) ([AP]M)$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Access Denied|Attention Required)|g-recaptcha|h-captcha/i;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/[\s.-]+/gu, '');

/** A Svuum order number, upper case and without spaces. */
export function normalizeSvuumNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters and digits`);
  return number;
}

/** A status's time as year, month, day, hour, minute and second, in either layout. */
function clockParts(value: string): [number, number, number, number, number, number] | undefined {
  const iso = CLOCK.exec(value);
  if (iso) return [1, 2, 3, 4, 5, 6].map((index) => Number(iso[index] ?? 0)) as [number, number, number, number, number, number];
  const meridiem = MERIDIEM_CLOCK.exec(value);
  const month = meridiem ? MONTHS.indexOf(meridiem[1]!) + 1 : 0;
  const hour = Number(meridiem?.[4]);
  if (!meridiem || !month || hour < 1 || hour > 12) return undefined;
  return [Number(meridiem[3]), month, Number(meridiem[2]), (hour % 12) + (meridiem[6] === 'PM' ? 12 : 0), Number(meridiem[5]), 0];
}

/** A status's wall clock, checked as a real date and time. */
function wallClock(value: unknown): string {
  const parts = clockParts(text(value, 40));
  if (!parts) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
  const [year, month, day, hour, minute, second] = parts;
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour
    || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
  }
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

/** One delivery's statuses, newest first, once each, staged by their code or else their wording. */
function readStatuses(delivery: Record<string, unknown>): CarrierEvent[] {
  const statuses = delivery.processTimeLineLogsList ?? [];
  if (!Array.isArray(statuses) || statuses.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of statuses`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const status of statuses) {
    if (!isRecord(status)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
    const description = text(status.status, 300);
    if (!description) continue;
    const local_time = wallClock(status.statusTime);
    const code = text(status.statusCode, 40).toUpperCase();
    const key = JSON.stringify([local_time, description, code]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = code ? svuumStage(code) : undefined;
    const worded = classifyWording(description, 'in_transit');
    const staged = mapped ? { stage: mapped, stage_source: 'carrier_map' as const }
      : worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {};
    events.push({ local_time, description, ...(code ? { provider_code: code } : {}), ...staged });
  }
  // Newest first, as the page lists them; the reply's order breaks ties.
  return events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
}

/**
 * The list for one number: the delivery of that number with the newest status. The order's details and the
 * statuses' remarks are not kept.
 */
export function parseSvuumReply(body: string, raw: string): CarrierResult {
  const number = normalizeSvuumNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!Array.isArray(reply) || reply.length > MAX_DELIVERIES || !reply.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of deliveries`);
  }
  if (!reply.length) throw new NotFoundError(PROVIDER);
  const deliveries = reply.filter((delivery) => typeof delivery.referenceNumber === 'string' && squeeze(delivery.referenceNumber) === number);
  if (!deliveries.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another delivery`);

  const read = deliveries.map(readStatuses).filter((events) => events.length);
  if (!read.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const events = read.reduce((newest, candidate) => (candidate[0]!.local_time! > newest[0]!.local_time! ? candidate : newest));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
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
