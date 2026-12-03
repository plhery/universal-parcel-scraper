/**
 * Wizmo's tracker. The tracking page at shipwizmo.com asks `GET /api/track-shipment?tracking_code=<number>`,
 * which answers a parcel it holds with its number (`trackingNumber`), the final-mile carrier's name
 * (`carrier`) and tracking link (`carrierTrackingUrl`), the latest status code, wording, place and update
 * time, and the events (`events`: `status`, `description`, `timestamp`, `location`). A number it does not
 * hold gets HTTP 404 and `{"error": "No tracking data found for this number"}`; a failure behind it gets
 * HTTP 502 and `{"error": "Failed to fetch tracking details"}`.
 *
 * When the reply names a carrier the page knows, or gives a tracking link, the page opens that carrier's
 * tracker with the number; otherwise it shows the events. It reads an event's time with Date and shows
 * it unchanged, so a time without an offset is the scan's wall clock.
 */
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { listsNewestFirst, scanTime } from '../../core/result/order.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { statusMap, wizmoCodeStage, wizmoEventStage } from './status.js';

export const PROVIDER = 'Wizmo';
export const WIZMO_MAX_BYTES = 512 * 1024;
/** The tracker's answer for a number it does not hold, with HTTP 404. */
export const WIZMO_NOT_FOUND = 'No tracking data found for this number';
const MAX_EVENTS = 300;
// Wizmo's own references. Its tracker also answers the final-mile carrier's number, which stays with that carrier.
const NUMBER = /^WD\d{10}$/;
// "2022-10-15T01:50" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
// The statuses that settle the parcel whatever its newest event says.
const SETTLED: ReadonlySet<string> = new Set(['DELIVERED', 'CANCELLED', 'CANCELED']);
// A firewall's or bot check's page in place of the tracker's JSON.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access Denied)|_cf_chl_opt|cf-turnstile|challenge-platform/i;

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, `${PROVIDER} returned ${message}`); };

/** A text field, or nothing; anything but a string or null is a changed reply. */
function text(value: unknown, max: number, what: string): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? clean(value, max) : invalid(`an invalid ${what}`);
}

/** A Wizmo reference, upper case and without spaces or hyphens. */
export function normalizeWizmoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/[\s-]+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} tracks its references of WD and ten digits`);
  return number;
}

/** Whether a reply is a block page instead of the tracker's JSON. */
export function isWizmoBlocked(body: string): boolean {
  return BLOCKED.test(body.slice(0, 64_000));
}

/** The tracker's reply as JSON, or the reason it is not one. */
export function wizmoJson(body: string): unknown {
  try {
    return JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (isWizmoBlocked(body)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`, { cause });
    // The site answers a path it does not route with its tracking app's page.
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`, { cause });
  }
}

/** An event's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function clockOf(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> {
  const match = CLOCK.exec(text(value, 40, 'event time'));
  if (!match) return invalid('an event without its time');
  const calendar = calendarDay(Number(match[1]), Number(match[2]), Number(match[3]));
  if (!calendar || Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6] ?? 0) > 59) return invalid('an invalid event time');
  const wall = `${calendar}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return { local_time: wall };
  const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

/** A status code, upper case, as the script compares it. */
const codeOf = (value: unknown, what: string) => text(value, 40, what).toUpperCase().replace(/\s+/g, '_');

/** One event: its time, wording, place and status code, staged by its wording, else its code. */
function eventOf(row: unknown): CarrierEvent | null {
  if (!isRecord(row)) return invalid('an invalid event');
  const status = text(row.status, 40, 'event status');
  const code = status.toUpperCase().replace(/\s+/g, '_');
  // The page shows the status when the event has no wording.
  const description = text(row.description, 300, 'event') || status;
  if (!description) return null;
  const location = text(row.location, 160, 'event place');
  const staged = wizmoEventStage(code, description);
  return {
    ...clockOf(row.timestamp),
    description,
    ...(location ? { location } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
}

/**
 * The final-mile carrier the reply names, when the catalog knows it. The page sends the number asked to
 * that carrier's tracker, so the carrier follows the parcel under it.
 */
function deliveryPartner(value: unknown): string | undefined {
  const name = text(value, 80, 'carrier');
  const partner = name ? carrierIdFromName(name) : undefined;
  return partner && partner !== 'wizmo' ? partner : undefined;
}

/** The tracker's error reply: a number it does not hold, a throttled request, or a failure it does not explain. */
export function wizmoRefusal(payload: unknown): never {
  const message = isRecord(payload) ? text(payload.error, 200, 'error') : '';
  if (message === WIZMO_NOT_FOUND) throw new NotFoundError(PROVIDER, `${PROVIDER} holds no parcel under this number`);
  if (message.includes('ThrottlerException')) throw new RateLimitedError(PROVIDER);
  throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
}

/**
 * The reply for one number: its events newest first, the parcel's status, and the final-mile carrier it
 * names. The reply must echo the number asked.
 */
export function parseWizmo(payload: unknown, raw: string): CarrierResult {
  const number = normalizeWizmoNumber(raw);
  if (!isRecord(payload)) return invalid('an unexpected reply');
  if (payload.trackingNumber === undefined && payload.error !== undefined) wizmoRefusal(payload);
  const echoed = text(payload.trackingNumber, 64, 'tracking number').toUpperCase().replace(/[\s-]+/g, '');
  if (!echoed) return invalid('a reply without its tracking number');
  if (echoed !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  if (payload.events !== null && payload.events !== undefined && !Array.isArray(payload.events)) return invalid('invalid events');
  const rows = (payload.events ?? []) as unknown[];
  if (rows.length > MAX_EVENTS) return invalid('too many events');
  const partner = deliveryPartner(payload.carrier);
  const facts = partner ? { delivery_carrier: partner } : {};

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    const event = eventOf(row);
    if (!event) continue;
    const key = JSON.stringify([event.time ?? event.local_time, event.description, event.location ?? '']);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  const latest = codeOf(payload.latestStatus, 'status');
  const summary = latest ? wizmoCodeStage(latest) : undefined;
  const wording = text(payload.latestDescription, 300, 'status wording');
  if (!events.length) {
    // The page shows a parcel without events as untracked, under the tracker's status.
    if (!summary && !wording) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without an event`, { reason: 'listed', deliveryCarrier: partner });
    return {
      status: summary ? languageStageStatus(summary) : 'unknown',
      ...(summary ? { current_stage: summary, current_stage_source: 'carrier_map' } : {}),
      last_status_text: wording || latest, last_update: null, expected_delivery: null, ...facts, summary_only: true, events: [],
    };
  }

  // Newest first, keeping the reply's order among scans of one time. Wall clocks and instants do not
  // compare, so a reply that mixes them keeps its own order.
  const oriented = listsNewestFirst(events) === false ? events.reverse() : events;
  const comparable = new Set(oriented.map((event) => scanTime(event)!.wall)).size === 1;
  const newestFirst = comparable ? oriented.sort((a, b) => scanTime(b)!.at - scanTime(a)!.at) : oriented;
  const newest = newestFirst[0]!;
  const lead = leadingScan(newestFirst, statusMap);
  // A delivery or a cancellation the tracker states settles the parcel; another status stands only when no event has a stage.
  const settled = summary && SETTLED.has(latest) ? summary : undefined;
  const stage = (settled ?? lead?.stage ?? summary) as Stage | undefined;
  const source = !settled && lead?.stage_source ? lead.stage_source : 'carrier_map';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    ...facts,
    events: newestFirst,
  };
}
