/**
 * Elit Post's tracker. The tracking page at elitpost.com asks `elitpost.com/api/public/tracking/<number>`,
 * which proxies the system that holds the shipment. A number it holds gets HTTP 200 and the number
 * (`tracking_number`), its status log (`logs`: a status key and `created_at`), the system's name (`system`)
 * and an `incident`, of which the page shows only `ship_sunk`. A failure is a non-2xx status with an error
 * code (`error`) and a Russian message: `box_not_found` for a number it does not hold, and
 * `tracking_unavailable`, `invalid_site_api_key`, `upstream_error` or `upstream_invalid_payload` when it
 * cannot ask the system.
 *
 * The page shows a log's time through `new Date`, so a time with an offset is an instant; one without is
 * kept as a wall clock.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { elitPostStatus, statusMap } from './status.js';

export const PROVIDER = 'Elit Post';
// A number's reply is a few kilobytes.
export const ELIT_POST_MAX_BYTES = 256 * 1024;
const MAX_LOGS = 300;
// Elit Post publishes no layout: 5 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
// An ISO time or "2026-03-05 09:12:00", with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/i;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|challenge-platform/i;
// The error codes for a tracker that cannot ask the system holding the shipment.
const UNAVAILABLE: ReadonlySet<string> = new Set(['tracking_unavailable', 'invalid_site_api_key', 'upstream_error', 'upstream_invalid_payload']);
// The page's notice for the `ship_sunk` incident.
const SHIP_SUNK = 'Unfortunately, your parcel was damaged as a result of the ship sinking.';

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** An Elit Post number, upper case and without spaces. */
export function normalizeElitPostNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** A log's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 946_684_800_000) return { time: new Date(value).toISOString() };
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7].toUpperCase() === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/** The error code of a reply, or an empty string. */
const errorCode = (reply: unknown) => (isRecord(reply) ? text(reply.error, 60) : '');

/** A failure reply: a number the tracker does not hold, a tracker that cannot ask, or a moved service. */
function readFailure(reply: unknown, status: number): never {
  const code = errorCode(reply);
  if (code === 'box_not_found' && status >= 400 && status < 500) throw new NotFoundError(PROVIDER);
  if (UNAVAILABLE.has(code)) throw new TransportError(PROVIDER, `${PROVIDER} tracking service is unavailable`, { status });
  // A route without the tracker's own error, such as a site's error page, is a moved service.
  throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
}

/**
 * The tracker's reply for one number, with its HTTP status: the status log newest first, staged by its
 * keys, and the incident the page shows. The reply must name the requested number when it names one.
 */
export function parseElitPostReply(body: string, raw: string, status = 200): CarrierResult {
  const number = normalizeElitPostNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    if (status < 200 || status >= 300) readFailure(null, status);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (status < 200 || status >= 300) readFailure(reply, status);
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (errorCode(reply)) {
    if (errorCode(reply) === 'box_not_found') throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the number up`);
  }
  const echoed = text(reply.tracking_number, 64);
  if (echoed && squeeze(echoed) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const logs = reply.logs ?? [];
  if (!Array.isArray(logs) || logs.length > MAX_LOGS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status log`);

  const seen = new Set<string>();
  const ranked: { event: CarrierEvent; rank: number }[] = [];
  for (const log of logs) {
    if (!isRecord(log)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
    const key = text(log.status, 80);
    if (!key) continue;
    // The page shows a log without a time as undated; it has no place in the history.
    if (log.created_at === null || log.created_at === undefined || log.created_at === '') continue;
    const when = readClock(log.created_at);
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
    const identity = JSON.stringify([when, key]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const known = elitPostStatus(key);
    // A key the page does not know is shown as it comes; its words may still say where the parcel is.
    const description = known?.wording ?? key.replace(/_/g, ' ');
    const worded = known ? null : classifyWording(description, 'in_transit');
    const staged = known ? { stage: known.stage, source: 'carrier_map' } : worded && worded.source !== 'none' ? worded : null;
    ranked.push({ event: { ...when, description, provider_code: key, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) },
      rank: known?.rank ?? -1 });
  }
  if (!ranked.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; logs at the same time put the later step of the page's list first, then keep the reply's order.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  ranked.sort((a, b) => (sortKey(a.event) < sortKey(b.event) ? 1 : sortKey(a.event) > sortKey(b.event) ? -1 : b.rank - a.rank));
  const events = ranked.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const scanned = lead?.stage as Stage | undefined;
  // The page's notice of a sinking ship stands over every status but a delivery.
  const sunk = reply.incident === 'ship_sunk' && scanned !== 'delivered';
  const stage: Stage | undefined = sunk ? 'exception' : scanned;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: sunk ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: sunk ? SHIP_SUNK : latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}
