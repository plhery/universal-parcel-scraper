/**
 * DIERA's tracker. The tracking page at tracking.diera.pl asks `dot.diera.pl/api/parcel/tracking/info/<number>`
 * with the token its own script carries, and draws the answer: a fixed list of steps (`deliveryStatuses`, each
 * an `id` and a `label`) as a progress bar marking the one whose `id` is the parcel's `currentStatus`, the
 * loading and unloading towns, their planned days, and the parcel's status in words. The reply also holds the
 * parcel's own key, the e-mail address for notices and the notice options, which the adapter leaves out with
 * the loading town and day.
 *
 * The reply gives no dated scans and does not repeat the number. A number DIERA does not hold gets HTTP 400
 * with `kod_opis` "Nie odnaleziono paczki", "parcel not found".
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'DIERA';
// A parcel's reply is a few kilobytes.
export const DIERA_MAX_BYTES = 128 * 1024;
const MAX_STEPS = 50;
// DIERA publishes no layout: 4 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{4,40}$/;
const NOT_FOUND = /^nie odnaleziono paczki\b/i;
const BAD_TOKEN = /^invalid token\b/i;
// "2026-03-06", or "06.03.2026" and "06-03-2026", each with or without a time.
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)?$/;
const POLISH_DAY = /^(\d{2})[.-](\d{2})[.-](\d{4})(?: \d{2}:\d{2}(?::\d{2})?)?$/;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A DIERA number, upper case and without spaces. */
export function normalizeDieraNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 40 letters, digits and hyphens`);
  return number;
}

/** A planned day the page prints as it comes, as an ISO day, or null when it is in no layout the adapter knows. */
function plannedDay(value: string): string | null {
  const iso = ISO_DAY.exec(value);
  if (iso) return calendarDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const polish = POLISH_DAY.exec(value);
  return polish ? calendarDay(Number(polish[3]), Number(polish[2]), Number(polish[1])) : null;
}

/** The refusal of an HTTP 400 reply: an unknown number is not found, a changed token a moved service. */
function refusal(body: string): never {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a refusal that is not JSON`);
  }
  const reason = isRecord(reply) ? text(reply.kod_opis, 200) : '';
  if (NOT_FOUND.test(reason)) throw new NotFoundError(PROVIDER);
  if (BAD_TOKEN.test(reason)) throw new TransportError(PROVIDER, `${PROVIDER} no longer takes the tracking page's token`);
  throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
}

/**
 * The reply for one number: the parcel's status, staged by its words, or as delivered when it is the last
 * step of the page's progress bar, and its planned unloading day while it travels.
 */
export function parseDieraReply(body: string, raw: string, httpStatus = 200): CarrierResult {
  normalizeDieraNumber(raw);
  if (httpStatus === 400) refusal(body);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const steps = reply.deliveryStatuses;
  if (!Array.isArray(steps) || steps.length > MAX_STEPS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of steps`);
  if (!steps.every((step) => isRecord(step) && typeof step.id === 'string' && typeof step.label === 'string')) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step`);
  }
  const current = reply.currentStatus;
  if (current !== null && current !== undefined && typeof current !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
  const planned = reply.plannedUnloadingDate;
  if (planned !== null && planned !== undefined && typeof planned !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid planned day`);
  const status = text(current, 200);
  if (!status) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  const rows = steps as { id: string; label: string }[];
  const index = rows.findIndex((step) => step.id === current);
  const label = index >= 0 ? text(rows[index]!.label, 200) : '';
  const worded = [label, status].filter(Boolean).map((words) => classifyWording(words, 'in_transit')).find((match) => match.source !== 'none');
  // The page's progress bar ends at its last step: a parcel there has come to the end of its journey.
  const last = index >= 0 && rows.length > 1 && index === rows.length - 1;
  const stage: Stage | undefined = worded?.stage ?? (last ? 'delivered' : undefined);
  const source = worded?.source ?? 'carrier_map';
  const due = stage === 'delivered' ? '' : text(planned, 40);
  const day = due ? plannedDay(due) : null;
  const town = text(reply.unloadingCity, 120);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: status,
    last_update: null,
    expected_delivery: day,
    ...(due && !day ? { unread_estimates: ['plannedUnloadingDate'] } : {}),
    ...(town ? { receiver_address: town } : {}),
    summary_only: true,
    events: [],
  };
}
