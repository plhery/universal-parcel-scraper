/**
 * MAKESEND's tracking page at app.makesend.asia/tracking. Its script first posts to `/api/generateAPIHeader`, which
 * answers `{resCode, clientToken, timeStamp, signature}`, then posts `{trackingID}` to
 * `api-merchant.makesend.asia/api/msa/tracking` with those three values as headers. A parcel comes back as
 * `{resCode: 200, trackingID, step}`: the page heads it with the number and draws each step, newest first, with its
 * status (`status`), time (`datetime`) and note (`description`); a "Delivering" step shows the page's own delivery
 * deadline in place of its note. Any other `resCode` is the page's "tracking number not found"; the service writes
 * `{resCode: 404, message: "Tracking ID not found"}` for a number it does not hold. The recipient's phone and the
 * proof-of-delivery photos are not read.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'MAKESEND';
export const MAKESEND_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// The form takes up to 32 characters and the page sends them in capitals; taken here as one number of 5 to 32
// letters, digits and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,32}$/;
// "2026-03-11 14:20:00" or "11/03/2026 14:20", with a T or without seconds; an ISO time may carry its offset.
const ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,6})?(Z|[+-]\d{2}:?\d{2})?$/;
const DAY_FIRST = /^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;
// The statuses the page's script names: three it draws as a delivery, and the step it draws with a deadline.
const STEP_STAGES: ReadonlyMap<string, Stage> = new Map([
  ['delivered', 'delivered'],
  ['delivered (delay)', 'delivered'],
  ['re-delivered', 'delivered'],
  ['delivering', 'out_for_delivery'],
]);
// The adapter stages the page's statuses itself; leadingScan only needs a map that passes nothing over.
const STATUS_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

// The page's province ids: Bangkok and its neighbours, then Chonburi and the others served from Bangkok by round.
const METRO: ReadonlySet<unknown> = new Set([1, 2, 3, 4, 5, 6]);
const CHONBURI = 7;
const NEAR: ReadonlySet<unknown> = new Set([CHONBURI, 9, 10, 11, 12]);

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const pad = (value: string | undefined) => (value ?? '0').padStart(2, '0');

/** The per-visit values the page's script sends with the lookup. */
export interface MakesendSignature {
  clientToken: string;
  timeStamp: string;
  signature: string;
}

/** A MAKESEND number, in capitals and without spaces, as the page sends it. */
export function normalizeMakesendNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 32 letters, digits and hyphens`);
  return number;
}

function json(body: string, what: string): unknown {
  try {
    return JSON.parse(body.trim());
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned ${what} that is not JSON`);
  }
}

/** The signing route's answer: the three values, or a refusal the page reads as a failure to load. */
export function parseMakesendSignature(body: string): MakesendSignature {
  const reply = json(body, 'a signature');
  if (!isRecord(reply) || !('resCode' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid signature`);
  if (reply.resCode !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not sign the lookup`, { reason: 'session_rejected' });
  const clientToken = text(reply.clientToken, 300);
  const timeStamp = typeof reply.timeStamp === 'number' ? String(reply.timeStamp) : text(reply.timeStamp, 40);
  const signature = text(reply.signature, 300);
  // Values go out as headers: printable ASCII only.
  const header = /^[\x21-\x7e]{1,300}$/;
  if (!header.test(clientToken) || !header.test(timeStamp) || !header.test(signature)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid signature`);
  }
  return { clientToken, timeStamp, signature };
}

/** A step's time: an instant when it carries an offset, otherwise its wall clock. */
function stepClock(value: unknown): { time?: string; local_time?: string } {
  const written = text(value, 40);
  const iso = ISO.exec(written);
  const dayFirst = iso ? null : DAY_FIRST.exec(written);
  if (!iso && !dayFirst) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
  const [year, month, day, hour, minute, second] = (iso
    ? [iso[1], iso[2], iso[3], iso[4], iso[5], iso[6]]
    : [dayFirst![3], dayFirst![2], dayFirst![1], dayFirst![4], dayFirst![5], dayFirst![6]]).map((part) => Number(part ?? 0)) as
    [number, number, number, number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  // A Buddhist-era year, or any year far from now, is not a clock the adapter knows how to read.
  if (year < 2000 || year > 2099 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || date.getUTCHours() !== hour
    || minute > 59 || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
  }
  const local = `${year}-${pad(String(month))}-${pad(String(day))}T${pad(String(hour))}:${pad(String(minute))}:${pad(String(second))}`;
  const offset = iso?.[7];
  if (!offset) return { local_time: local };
  const zone = offset === 'Z' ? 'Z' : `${offset.slice(0, 3)}:${offset.slice(-2)}`;
  return { time: new Date(`${local}${zone}`).toISOString() };
}

/**
 * The hour the page's script promises a delivery before, from the two provinces and the pickup round: 18:00 for the
 * first round of three and 20:00 for the others, or none where the page says to ask the staff.
 */
function deadlineHour(from: unknown, to: unknown, round: unknown): number | undefined {
  if (!Number.isInteger(from) || !Number.isInteger(to)) return undefined;
  const byRound = Number.isInteger(round) && Number(round) >= 1 && Number(round) <= 9 ? (Number(round) % 3 === 1 ? 18 : 20) : undefined;
  if (METRO.has(from)) return METRO.has(to) || NEAR.has(to) ? byRound : 20;
  if (from === to || from !== CHONBURI) return 20;
  return METRO.has(to) ? byRound : undefined;
}

/** When a parcel out for delivery is to come at the latest: the page's hour on the day of that step, in Thailand. */
function deadline(step: CarrierEvent, reply: Record<string, unknown>): string | null {
  const hour = step.provider_code?.toLowerCase() === 'delivering'
    ? deadlineHour(reply.pickupProvinceID, reply.dropProvinceID, reply.pickupRound) : undefined;
  if (!hour) return null;
  // Thailand keeps +07:00 all year.
  const left = step.local_time ?? new Date(Date.parse(step.time!) + 7 * 3_600_000).toISOString().slice(0, 19);
  const by = `${left.slice(0, 10)}T${hour}:00:00`;
  return left < by ? `${by}+07:00` : null;
}

/** The stage of a step's status: the page's own four, else the shared wording rules. */
function stepStage(status: string): { stage: Stage; stage_source: string } | undefined {
  const mapped = STEP_STAGES.get(status.toLowerCase());
  if (mapped) return { stage: mapped, stage_source: 'carrier_map' };
  const worded = classifyWording(status, 'in_transit');
  return worded.source === 'none' ? undefined : { stage: worded.stage, stage_source: worded.source };
}

/** The lookup's answer for one number: its steps newest first. */
export function parseMakesendReply(body: string, raw: string): CarrierResult {
  const number = normalizeMakesendNumber(raw);
  const reply = json(body, 'a reply');
  if (!isRecord(reply) || !('resCode' in reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.resCode === 404 && /^tracking id not found$/i.test(text(reply.message, 100))) {
    throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  }
  if (reply.resCode !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  // The page heads the parcel with the number the reply names.
  const named = squeeze(text(reply.trackingID, 64));
  if (named && named !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const steps = reply.step ?? [];
  if (!Array.isArray(steps) || steps.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid steps`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  for (const [index, step] of (steps as unknown[]).entries()) {
    if (!isRecord(step)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step`);
    const status = text(step.status, 120);
    if (!status) continue;
    const clock = stepClock(step.datetime);
    // A "Delivering" step shows the page's deadline in place of its note.
    const note = status.toLowerCase() === 'delivering' ? '' : text(step.description, 400);
    const description = note && note.toLowerCase() !== status.toLowerCase() ? `${status} - ${note}` : status;
    const key = JSON.stringify([clock.time ?? clock.local_time, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = stepStage(status);
    kept.push({ index, event: { ...clock, description, provider_code: status, ...(staged ?? {}) } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first, as the page lists them; steps of one clock keep the page's order. Instants and wall clocks do not
  // compare, so a reply that mixes them keeps the page's order.
  const instants = kept.filter(({ event }) => event.time).length;
  if (instants === 0 || instants === kept.length) {
    const at = (event: CarrierEvent) => event.time ?? event.local_time!;
    kept.sort((a, b) => at(b.event).localeCompare(at(a.event)) || a.index - b.index);
  }
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  const receiver = text(reply.receiverName, 120);
  const address = text(reply.address, 300);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: deadline(latest, reply),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(address ? { receiver_address: address } : {}),
    events,
  };
}
