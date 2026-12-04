/**
 * SAMUS's tracker. The tracking page at samus.lt asks `pinky.samus.lt/webservice/websiteDetails/{number}/`,
 * which answers `status` 1 and "Letter not found" for a number it does not hold. For one it holds it answers
 * the parcel's `details`: its numbers (`request_barcode`, `barcode`, `foreign_barcode` for a post's code),
 * its current status code (`state`) and its steps (`states`: `state`, `time`). The page words each code from
 * a status table it embeds, and shows only the codes that table lists. A post that takes the parcel over tracks it
 * under the `foreign_barcode` the page shows as the parcel's code.
 *
 * A step's time is "2026-03-14 10:32:05" without a zone, and the page shows its date and its hour and minute
 * unchanged, so it is a wall clock.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { samusCodeStage, samusWording, statusMap } from './status.js';

export const PROVIDER = 'SAMUS';
// A parcel's reply is a few kilobytes.
export const SAMUS_MAX_BYTES = 256 * 1024;
const MAX_EVENTS = 300;
// SAMUS's API documentation gives S10 numbers ending in LT; its tracker takes the number in its address, so 6 to 40 letters and digits with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-03-14 10:32:05", seconds optional.
// The post's code for the parcel.
const ONWARD = /^[A-Z0-9]{4,40}$/;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A SAMUS number, upper case and without spaces. */
export function normalizeSamusNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** A step's wall clock, checked as a real date and time. */
function wallClock(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
  }
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
}

/** The reply for one number: its steps newest first, worded and staged by the page's status table. */
export function parseSamusReply(body: string, raw: string): CarrierResult {
  const number = normalizeSamusNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The page reads status 1 as a letter it does not hold, whatever the message.
  if (reply.status === 1 || reply.status === '1') throw new NotFoundError(PROVIDER);
  const details = reply.details;
  if (details === undefined || details === null) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the parcel`);
  if (!isRecord(details)) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid parcel details`);
  // The parcel's numbers, when the reply gives them, include the one asked.
  const numbers = [details.request_barcode, details.barcode, details.foreign_barcode].map((value) => squeeze(text(value, 64))).filter(Boolean);
  if (numbers.length && !numbers.includes(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const onward = squeeze(text(details.foreign_barcode, 64));
  const steps = details.states ?? [];
  if (!Array.isArray(steps) || steps.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of steps`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const step of steps) {
    if (!isRecord(step)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step`);
    const code = text(step.state, 20);
    const local_time = wallClock(step.time);
    // The page shows only the codes its status table lists.
    const description = samusWording(code);
    if (!description) continue;
    const key = `${local_time}|${code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ local_time, description, provider_code: code, stage: samusCodeStage(code)!, stage_source: 'carrier_map' });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; steps at the same time keep the reply's order.
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const current = text(details.state, 20);
  const coded = samusCodeStage(current);
  const lead = coded ? undefined : leadingScan(events, statusMap);
  const stage = coded ?? (lead?.stage as Stage | undefined);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: (coded ? samusWording(current) : undefined) ?? latest.description!,
    ...(coded ? { provider_code: current } : {}),
    ...(ONWARD.test(onward) && onward !== number ? { delivery_tracking_number: onward } : {}),
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
