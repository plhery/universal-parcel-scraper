/**
 * Aloha Freight's Quick Shipment Search. The portal at alohafreight.com/portal/ posts the number as
 * `keyword`, with `task=shipments/lookup`, to `/portal/ajax.php`, which answers `data.status` "1" and the
 * shipment's milestones: the freight bill (`pro`), the vessel and voyage (`vsl_vyg`), and the sailing
 * (`sail_date`), unloading (`unload_date`), arrival estimate (`eta`), delivery appointment
 * (`appointment_date`) and delivery (`delivery_date`) dates. A number it holds nothing for gets status "0"
 * and the error "No shipments found.". An `api` list beside the reply echoes the keyword asked.
 *
 * The dates carry no time of day, so each milestone keeps its day alone.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, PlannedEvent } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Aloha Freight';
// A reply is under a kilobyte.
export const ALOHA_MAX_BYTES = 64 * 1024;
// Aloha publishes no layout for its freight bill, invoice and quote numbers: 4 to 20 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,20}$/;
const NO_SHIPMENT = /^no shipments? found\b/i;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha|awswaf|access denied/i;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
// "03/11/2026" or "3/11/26", as a US system writes a day, with an optional time of day.
const US_DAY = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?)?$/i;
// "2026-03-11", with an optional time of day.
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
// "11 MAR 2026" or "11MAR26".
const DAY_MONTH = /^(\d{1,2})[\s-]?([A-Z]{3})[A-Z]*\.?[\s-]?(\d{4}|\d{2})$/i;
// "Mar 11, 2026".
const MONTH_DAY = /^([A-Z]{3})[A-Z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/i;
// Guam's clock, the most advanced of Aloha's terminals: a day it has not begun is still to come everywhere Aloha ships.
const GUAM_OFFSET_MS = 10 * 3_600_000;

const squeeze = (value: string) => value.toUpperCase().replace(/[\s-]+/gu, '');

/** An Aloha Freight number, upper case and without spaces, as the search sends it. */
export function normalizeAlohaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 20 letters, digits and hyphens`);
  return number;
}

/** A field the portal's script shows: text, or empty when the reply leaves it null or gives an empty list or object. */
function field(record: Record<string, unknown>, key: string, max: number): string {
  const value = record[key];
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return clean(value, max);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if ((Array.isArray(value) && value.length === 0) || (isRecord(value) && Object.keys(value).length === 0)) return '';
  throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid ${key}`);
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

/**
 * A milestone's date as the portal shows it: its day, `YYYY-MM-DD`, or a wall clock when it also gives a
 * time. Empty, or words without a digit such as "TBA", is no date; other text is a changed reply.
 */
export function milestoneClock(text: string): string | null {
  if (!/\d/.test(text)) return null;
  let match = US_DAY.exec(text);
  let clock: string | null = null;
  if (match) clock = wallClock(year(match[3]!), Number(match[1]), Number(match[2]), match[4], match[5], match[6], match[7]);
  else if ((match = ISO_DAY.exec(text))) clock = wallClock(Number(match[1]), Number(match[2]), Number(match[3]), match[4], match[5], match[6]);
  else if ((match = DAY_MONTH.exec(text))) clock = wallClock(year(match[3]!), MONTHS.indexOf(match[2]!.toUpperCase()) + 1, Number(match[1]));
  else if ((match = MONTH_DAY.exec(text))) clock = wallClock(Number(match[3]), MONTHS.indexOf(match[1]!.toUpperCase()) + 1, Number(match[2]));
  if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid date`);
  return clock;
}

interface Milestone { key: string; done: string; planned: string; stage: Stage }

/** The shipment's milestones, newest first: what each date says once its day has come, and before. */
const milestones = (vessel: string): Milestone[] => [
  { key: 'delivery_date', done: 'Delivered', planned: 'Delivery planned', stage: 'delivered' },
  { key: 'unload_date', done: 'Unloaded from the vessel', planned: 'Unloading planned', stage: 'in_transit' },
  { key: 'sail_date', done: vessel ? `Sailed on ${vessel}` : 'Sailed', planned: vessel ? `Sailing planned on ${vessel}` : 'Sailing planned',
    stage: 'in_transit' },
];

function readReply(body: string): Record<string, unknown> {
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || !isRecord(reply.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  return reply;
}

/** Whether the reply is about the number asked: its freight bill, or the keyword the reply echoes. */
function answersFor(reply: Record<string, unknown>, data: Record<string, unknown>, number: string): boolean {
  if (squeeze(field(data, 'pro', 40)) === squeeze(number)) return true;
  const calls = Array.isArray(reply.api) ? reply.api : [];
  return calls.some((call) => isRecord(call) && isRecord(call.parameters) && typeof call.parameters.keyword === 'string'
    && squeeze(call.parameters.keyword) === squeeze(number));
}

/**
 * The search's reply for one number: the milestones whose day has come, newest first, and the others as
 * planned steps. The port, the arrival estimate and the appointment of a delivered shipment, and the
 * delivery note are not read.
 */
export function parseAlohaReply(body: string, raw: string, now = Date.now()): CarrierResult {
  const number = normalizeAlohaNumber(raw);
  const reply = readReply(body);
  const data = reply.data as Record<string, unknown>;
  const status = field(data, 'status', 8);
  if (status === '0') {
    const error = Array.isArray(data.error) ? data.error.map((item) => clean(item, 200)).join(' ') : field(data, 'error', 200);
    if (NO_SHIPMENT.test(error)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  }
  if (status !== '1') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
  if (!answersFor(reply, data, number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);

  const today = new Date(now + GUAM_OFFSET_MS).toISOString().slice(0, 10);
  const due = (clock: string) => clock.slice(0, 10) <= today;
  const events: CarrierEvent[] = [];
  const planned: PlannedEvent[] = [];
  for (const milestone of milestones(field(data, 'vsl_vyg', 80))) {
    const clock = milestoneClock(field(data, milestone.key, 40));
    if (!clock) continue;
    if (due(clock)) events.push({ local_time: clock, description: milestone.done, stage: milestone.stage, stage_source: 'carrier_map' });
    else planned.push({ local_time: clock, description: milestone.planned, stage: milestone.stage });
  }
  const delivered = events.some((event) => event.stage === 'delivered');
  if (!delivered) {
    // The portal shows the arrival estimate until the delivery, and the appointment beside it.
    const eta = milestoneClock(field(data, 'eta', 40));
    if (eta) planned.push({ local_time: eta, description: 'Estimated arrival' });
    const appointment = milestoneClock(field(data, 'appointment_date', 40));
    if (appointment) planned.push({ local_time: appointment, description: 'Delivery appointment', stage: 'delivered' });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the shipment without a milestone`, { reason: 'listed', plannedEvents: planned });

  // Newest first; milestones of one day keep their order, the delivery before the unloading before the sailing.
  const order = events.map((event, index) => ({ event, index }))
    .sort((a, b) => (a.event.local_time! < b.event.local_time! ? 1 : a.event.local_time! > b.event.local_time! ? -1 : a.index - b.index))
    .map(({ event }) => event);
  const latest = order[0]!;
  const stage = latest.stage as Stage;
  return {
    status: languageStageStatus(stage),
    current_stage: stage,
    current_stage_source: 'carrier_map',
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(planned.length ? { planned_events: planned } : {}),
    events: order,
  };
}
