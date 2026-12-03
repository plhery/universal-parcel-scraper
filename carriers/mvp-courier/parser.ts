/**
 * MVP Courier's tracker, a white label of the Synlog platform. The tracking page at mvp.synlog.io asks
 * `/events?barcode=` for one number and gets back the number (`barcode`), a count and the shipment's
 * status changes (`events`): when each was written (`Created`), the status before and after it
 * (`OldValue`, `NewValue`, platform codes the page words in Greek) and whether it belongs to the shipment
 * (`nodes`) or to the route carrying it (`routes`, in `SourceTable`). A number the platform does not hold
 * gets an empty list, which the page words as no shipment found with this code.
 *
 * The page shows the times in UTC, as its table's caption says.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { isHiddenMvpRow, mvpCodeStage, mvpLabel, statusMap } from './status.js';

export const PROVIDER = 'MVP Courier';
// A shipment's changes are a few kilobytes.
export const MVP_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 500;
// MVP publishes no layout: 5 to 64 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,64}$/i;
// "2026-03-13T09:48:37.000Z" as the platform's JSON writes a time, or a time without an offset, which the page shows as UTC.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|challenge-platform/i;

/** Whether the body is Cloudflare's browser check, which the platform sits behind. */
export const isMvpChallenge = (body: string): boolean => CHALLENGE.test(body.slice(0, 64_000));

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An MVP Courier number without spaces, as the tracking page sends it. */
export function normalizeMvpNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 96 ? raw.replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 64 letters, digits and hyphens`);
  return number;
}

/** A change's instant: its own offset, else UTC as the page shows it, checked as a real date and time. */
function changeTime(value: unknown): string {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
  }
  const offset = !match[7] || match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}${offset}`).toISOString();
}

/** A change's stage: the platform's code, else the shared rules on a code the page does not name. */
function changeStage(code: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const mapped = mvpCodeStage(code);
  if (mapped) return { stage: mapped, stage_source: 'carrier_map' };
  if (mvpLabel(code) !== undefined) return {};
  const worded = classifyWording(code, 'in_transit');
  return worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source };
}

/** The reply for one number: its status changes newest first, staged by the platform's codes. */
export function parseMvpReply(body: string, raw: string): CarrierResult {
  const number = normalizeMvpNumber(raw);
  if (isMvpChallenge(body)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (typeof reply.error === 'string') throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (typeof reply.barcode !== 'string' || !Array.isArray(reply.events) || reply.events.length > MAX_EVENTS) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  }
  // The platform echoes the number it looked up; another one is not this parcel's answer.
  if (reply.barcode.replace(/\s+/gu, '').toUpperCase() !== number.toUpperCase()) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }
  if (!reply.events.length) throw new NotFoundError(PROVIDER);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const change of reply.events) {
    if (!isRecord(change)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status change`);
    const time = changeTime(change.Created);
    const code = text(change.NewValue, 80);
    // A change without a status, which the page words as none, says nothing; the page hides some route rows.
    if (!code || isHiddenMvpRow(code, text(change.SourceTable, 40))) continue;
    const description = mvpLabel(code) ?? code;
    const key = JSON.stringify([time, code]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ time, description, provider_code: code, ...changeStage(code) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; changes at the same instant keep the platform's order, the later one first.
  const indexed = events.map((event, index) => ({ event, index }));
  indexed.sort((a, b) => (a.event.time! < b.event.time! ? 1 : a.event.time! > b.event.time! ? -1 : b.index - a.index));
  const ordered = indexed.map(({ event }) => event);
  const latest = ordered[0]!;
  const lead = leadingScan(ordered, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    events: ordered,
  };
}
