/**
 * TumaBoda's tracker, `GET testapi.tumaboda.co.ke/api/embed/track/<code>`, which the tracking page's frame asks.
 * Its script reads the delivery's code (`trackingCode`), its status code, a cancellation reason, the times of its
 * steps (`timeline`: `createdAt`, `acceptedAt`, `arrivedAtPickupAt`, `pickedUpAt`, `deliveredAt`), a live ETA, the
 * rider, the proof of delivery, the package and its pickup and drop-off. A code it holds nothing for gets HTTP 404
 * with `{"error":"Not found"}`; a path it does not serve gets an empty 404.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, tumabodaLabel, tumabodaStage } from './status.js';

export const PROVIDER = 'TumaBoda';
// A delivery's reply is a few kilobytes.
export const TUMABODA_MAX_BYTES = 256 * 1024;
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{2,30}[A-Z0-9]$/;
// The form's example code, TB-88492, keeps a hyphen that a number typed or stored without separators loses.
const BARE_EXAMPLE_SHAPE = /^(TB)(\d{3,12})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha/i;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;
const TERMINAL = new Set(['delivered', 'cancelled', 'failed']);
// The frame's steps and the times it shows them at.
const STEPS = [['createdAt', 'pending'], ['acceptedAt', 'accepted'], ['pickedUpAt', 'picked_up'], ['deliveredAt', 'delivered']] as const;

const squeeze = (value: string) => value.toUpperCase().replace(/[\s-]+/g, '');

/** A TumaBoda code as the tracking form sends it: upper case, with the hyphen of the form's example. */
export function normalizeTumabodaNumber(raw: string): string {
  const typed = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/g, '') : '';
  const bare = BARE_EXAMPLE_SHAPE.exec(typed);
  const number = bare ? `${bare[1]}-${bare[2]}` : typed;
  if (!NUMBER.test(number) || number.includes('--')) throw new InvalidInputError(PROVIDER, `${PROVIDER} codes are letters, digits and hyphens`);
  return number;
}

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/** The tracker's 404: its own answer for a code it does not hold, or a path it does not serve. */
export function parseTumabodaMissing(body: string): never {
  if (!body.trim()) throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: 404 });
  const reply = json(body);
  if (isRecord(reply) && /^not found$/i.test(clean(reply.error, 60))) throw new NotFoundError(PROVIDER);
  throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status: 404 });
}

/** A step's time: an instant when the API states its offset or gives epoch milliseconds, else its wall clock. */
function when(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value) && value > 1e12 && value < 1e14) {
    return { time: new Date(value).toISOString().replace('.000Z', 'Z') };
  }
  const parsed = explicitOffsetTime(value);
  if (parsed) return { time: parsed.iso };
  const match = typeof value === 'string' ? CLOCK.exec(value.trim()) : null;
  if (match) {
    const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
    const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
    if (check.getUTCMonth() === month - 1 && check.getUTCDate() === day && check.getUTCHours() === hour && check.getUTCMinutes() === minute) {
      return { local_time: `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}` };
    }
  }
  throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
}

// Kenya keeps UTC+3 all year: a wall clock orders with the instants at that offset.
const order = (event: CarrierEvent): number => Date.parse(event.time ?? `${event.local_time}+03:00`);

/** The delivery's steps, newest first, under the words the tracking frame shows them with. */
function history(timeline: Record<string, unknown>): CarrierEvent[] {
  const events: CarrierEvent[] = [];
  for (const [field, code] of STEPS) {
    const at = when(timeline[field]);
    if (!at) continue;
    const description = tumabodaLabel(code);
    const staged = tumabodaStage(code, description);
    events.push({ ...at, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  return events.sort((a, b) => order(b) - order(a));
}

/** The delivery the tracker returned for the code, bound to that code when the reply names one. */
export function parseTumabodaReply(body: string, raw: string): CarrierResult {
  const number = normalizeTumabodaNumber(raw);
  const reply = json(body);
  if (!isRecord(reply) || typeof reply.status !== 'string' || !isRecord(reply.timeline)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid delivery`);
  }
  const code = clean(reply.trackingCode, 64);
  if (code && squeeze(code) !== squeeze(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another code`);

  const events = history(reply.timeline);
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the delivery without dated steps`, { reason: 'listed' });
  const latest = events[0]!;
  const status = clean(reply.status, 60).toLowerCase();
  const label = tumabodaLabel(status);
  // The delivery's own status says where it stands; the newest staged step stands in when it has no stage.
  const own = tumabodaStage(status, label);
  const lead = leadingScan(events, statusMap);
  const stage = (own?.stage ?? lead?.stage) as Stage | undefined;
  const source = own ? own.source : lead?.stage_source ?? 'carrier_map';
  // The rider who collects the parcel brings it; before that they are on their way to the sender. The page names none
  // on a delivery that failed or was cancelled.
  const underWay = events.some((event) => event.description === tumabodaLabel('picked_up'));
  const rider = underWay && (status === 'delivered' || !TERMINAL.has(status)) && isRecord(reply.rider) ? clean(reply.rider.firstName, 80) : '';
  const place = isRecord(reply.dropoff) ? clean(reply.dropoff.name, 200) : '';
  const delivered = status === 'delivered' ? when(reply.timeline.deliveredAt)?.time ?? null : null;
  // The live ETA of a delivery under way, in epoch milliseconds.
  const target = isRecord(reply.eta) && !TERMINAL.has(status) ? reply.eta.targetEpochMs : null;
  const eta = typeof target === 'number' && target > 1e12 && target < 1e14 ? when(target)!.time! : null;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: label,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: eta,
    ...(delivered ? { delivered_at: delivered } : {}),
    ...(rider ? { courier_name: rider } : {}),
    ...(place ? { receiver_address: place } : {}),
    events,
  };
}
