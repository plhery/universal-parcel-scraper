/**
 * Nord Wheel's tracker. The tracking page at nordw.ru/tracking/ posts the waybill as `code`, written НФ-0 and
 * seven digits, to `/ajax/track-consignment/`, which answers JSON: `status` "success" and, under `data`, the
 * waybill (`code`), the terminals it goes from and to (`source`, `destination`), a status wording
 * (`displayStatus`) and four days without a time: the request (`dateFence`), the expected delivery
 * (`plannedDeliveryDate`), ready for collection from (`dateReady`) and the handover (`dateDelivery`). There is
 * no list of scans. The popup markup beside the data (`message`) is not read.
 *
 * A waybill the tracker does not hold gets no terminals, no days and "Информация не найдена. Возможен технический
 * сбой, зайдите пожалуйста чуть позже." ("no information found; a technical failure is possible, come back
 * later"), the words the page also shows when its own request fails.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, PlannedEvent } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { nordWheelStage } from './status.js';

export const PROVIDER = 'Nord Wheel';
// A reply is about six kilobytes, most of it the popup's markup.
export const NORD_WHEEL_MAX_BYTES = 256 * 1024;
// НФ-0 and seven digits; the tracker also takes the digits alone, without the prefix and the leading zeros.
const NUMBER = /^(?:НФ)?(\d{1,8})$/u;
const NOT_FOUND = /^Информация\s+не\s+найдена/iu;
// "Не удалось пройти проверку на спам…" ("the spam check was not passed"): the page sends a reCAPTCHA token.
const SPAM_CHECK = /проверк\S*\s+на\s+спам/iu;
const CHALLENGE = /qrator|_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha|access denied/i;
// "01.09.2025", or "2025-09-01".
const DAY = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$|^(\d{4})-(\d{2})-(\d{2})$/;
// Moscow's clock, all year: a day it has not begun has not come for Nord Wheel's terminals.
const MOSCOW_OFFSET_MS = 3 * 3_600_000;

interface Milestone { key: string; description: string; stage: Stage; at: 'source' | 'destination' }

/** The days the page shows as done, newest first, with the page's own words and the terminal each happens at. */
const MILESTONES: readonly Milestone[] = [
  { key: 'dateDelivery', description: 'Выдан', stage: 'delivered', at: 'destination' },
  { key: 'dateReady', description: 'Готов к выдаче', stage: 'ready_for_pickup', at: 'destination' },
  { key: 'dateFence', description: 'Заявка', stage: 'registered', at: 'source' },
];

const squeeze = (value: string) => value.toUpperCase().replace(/[\s-]+/gu, '');

/** A Nord Wheel waybill as its tracker asks it: НФ-0 and seven digits, from the full form or the digits alone. */
export function normalizeNordWheelNumber(raw: string): string {
  const compact = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/[\s.-]+/gu, '') : '';
  const match = NUMBER.exec(compact);
  const digits = match ? match[1]!.replace(/^0+/u, '') : '';
  if (!digits || digits.length > 7) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are НФ-0 and seven digits`);
  return `НФ-0${digits.padStart(7, '0')}`;
}

/** A field the page shows: text, or empty when the reply leaves it null. */
function field(data: Record<string, unknown>, key: string, max: number): string {
  const value = data[key];
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return clean(value, max);
  throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid ${key}`);
}

/** A day as `YYYY-MM-DD`; null when the reply gives none, and a changed reply when it is not a real day. */
function day(text: string): string | null {
  if (!text) return null;
  const match = DAY.exec(text);
  const year = match ? Number(match[3] ?? match[4]) : 0;
  const calendar = !match || year < 2000 || year > 2100 ? null
    : match[3] ? calendarDay(year, Number(match[2]), Number(match[1])) : calendarDay(year, Number(match[5]), Number(match[6]));
  if (!calendar) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid date`);
  return calendar;
}

function readReply(body: string): Record<string, unknown> {
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/u, ''));
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  return reply;
}

/**
 * The tracker's reply for one waybill: the days that have come as milestones, newest first, at the terminal each
 * happens at, a day still to come as a planned step, and the status wording as the current status.
 */
export function parseNordWheelReply(body: string, raw: string, now = Date.now()): CarrierResult {
  const code = normalizeNordWheelNumber(raw);
  const reply = readReply(body);
  if (reply.status !== 'success') {
    if (typeof reply.error === 'string' && SPAM_CHECK.test(reply.error)) throw new ChallengeError(PROVIDER, `${PROVIDER} asks for a reCAPTCHA with the lookup`);
    if (typeof reply.status === 'string') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
  }
  const data = reply.data;
  if (!isRecord(data) || typeof data.code !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without the waybill`);
  if (squeeze(data.code) !== squeeze(code)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another waybill`);

  const source = field(data, 'source', 120);
  const destination = field(data, 'destination', 120);
  const display = field(data, 'displayStatus', 300);
  const days = new Map(['dateFence', 'plannedDeliveryDate', 'dateReady', 'dateDelivery'].map((key) => [key, day(field(data, key, 40))]));
  // The page shows a waybill only with both terminals, and its status wording otherwise.
  if (!source || !destination) {
    // The tracker's own flag is "Y" for an unknown waybill too; another flag or a day beside the wording is no plain miss.
    if (NOT_FOUND.test(display) && data.status === 'Y' && [...days.values()].every((value) => !value)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without the waybill's route`);
  }

  const today = new Date(now + MOSCOW_OFFSET_MS).toISOString().slice(0, 10);
  const events: CarrierEvent[] = [];
  const planned: PlannedEvent[] = [];
  for (const milestone of MILESTONES) {
    const local_time = days.get(milestone.key);
    if (!local_time) continue;
    const location = milestone.at === 'source' ? source : destination;
    if (local_time <= today) events.push({ local_time, location, description: milestone.description, stage: milestone.stage, stage_source: 'carrier_map' });
    else planned.push({ local_time, location, description: milestone.description, stage: milestone.stage });
  }
  const delivered = events.some((event) => event.stage === 'delivered');
  const expected = delivered ? null : days.get('plannedDeliveryDate') ?? null;
  if (!events.length) {
    throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the waybill without a day`, { reason: 'listed', plannedEvents: planned });
  }

  // Newest first; milestones of one day keep their order, the handover before ready for collection before the request.
  const order = events.map((event, index) => ({ event, index }))
    .sort((a, b) => (a.event.local_time! < b.event.local_time! ? 1 : a.event.local_time! > b.event.local_time! ? -1 : a.index - b.index))
    .map(({ event }) => event);
  const latest = order[0]!;
  // The status wording is the order's current status, which can stand ahead of its days: in transit, or cancelled.
  const worded = display ? nordWheelStage(display) : null;
  const stage = (worded?.stage ?? latest.stage) as Stage;
  return {
    status: languageStageStatus(stage),
    current_stage: stage,
    current_stage_source: worded?.source ?? 'carrier_map',
    last_status_text: display || latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: expected,
    ...(planned.length ? { planned_events: planned } : {}),
    events: order,
  };
}
