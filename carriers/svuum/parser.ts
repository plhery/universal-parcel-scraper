/**
 * Svuum's tracker, its tenant `svm` of FarEye's tracking page at live.svuum.com. The page asks
 * `/track-referenceNo/get_status_multiple` with the company code, the number (`referenceNumber`), the delivery
 * process (`processMasterIds`) and `onlyLatest`, and gets a list of the deliveries it holds: each with its number
 * (`referenceNumber`), the order's details (`processDataList`, labelled by `processTrackAttributeDtoList`) and its
 * statuses (`processTimeLineLogsList`), newest first, each with its wording (`status`), its time (`statusTime`)
 * and the courier's remarks. A delivery found by another of its details has another number. A number it holds
 * nothing for gets an empty list; the page then shows "No Tracking Status Found".
 *
 * FarEye writes a status's time as "2026-08-04 14:28:57" on the company's clock, and the page shows it as it
 * comes, so it is a wall clock.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Svuum';
export const SVUUM_MAX_BYTES = 512 * 1024;
const MAX_DELIVERIES = 50;
const MAX_EVENTS = 300;
// Shops give their own order numbers: 4 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,40}$/;
// "2026-08-04 14:28:57", seconds optional.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Access Denied|Attention Required)|g-recaptcha|h-captcha/i;

/** The statuses carry no code and no real reply has shown their wording yet: the shared rules stage it. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/[\s.-]+/gu, '');

/** A Svuum order number, upper case and without spaces. */
export function normalizeSvuumNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters and digits`);
  return number;
}

/** A status's wall clock, checked as a real date and time. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, Number(match[6] ?? 0)));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
  }
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** One delivery's statuses, newest first, once each, staged by their wording. */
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
    const key = JSON.stringify([local_time, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = classifyWording(description, 'in_transit');
    events.push({ local_time, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  // Newest first, as the page lists them; the reply's order breaks ties.
  return events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
}

/**
 * The list for one number: the delivery of that number with the newest status. The order's details and the
 * courier's remarks and location are not kept.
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
