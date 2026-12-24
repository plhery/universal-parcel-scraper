/**
 * Karibu Parcels' tracker, `GET pudo.express/api/track-parcel?tracking_id=<number>`, which the home page's
 * tracking form asks. Its script reads `success` and the parcel in `data`: its number (`tracking_id`), its status
 * code (`current_status`), its towns and current location, and its history (`status_history`, each a `status` code,
 * a `created_at` time and a `location`). A number it holds nothing for gets HTTP 404 with `success` false and the
 * message "No parcel found with the provided details".
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { karibuLabel, karibuStage, statusMap } from './status.js';

export const PROVIDER = 'Karibu Parcels';
// A parcel's reply is a few kilobytes.
export const KARIBU_MAX_BYTES = 256 * 1024;
const MAX_STEPS = 200;
// No public page shows a whole number; the form's placeholder is letters and digits.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,32}$/;
const NOT_FOUND = /^no parcel found\b/i;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha/i;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;
const NO_PLACE = /^(?:n\/?a|none|null|unknown|-+)$/i;

const squeeze = (value: string) => value.toUpperCase().replace(/[\s-]+/g, '');

/** A Karibu Parcels number, upper case and without spaces or hyphens. */
export function normalizeKaribuNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 4 to 32 letters and digits`);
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

const notFound = (reply: unknown): boolean => isRecord(reply) && reply.success === false && NOT_FOUND.test(clean(reply.message, 300));

/** The tracker's answer to a lookup it refused, with HTTP 404 or 422. */
export function parseKaribuRefusal(body: string, status: number): never {
  const reply = json(body);
  if (notFound(reply)) throw new NotFoundError(PROVIDER);
  // A number the form's validation refuses.
  if (status === 422 && isRecord(reply) && isRecord(reply.errors)) throw new InvalidInputError(PROVIDER, `${PROVIDER} does not take this number`);
  // Another 404 is a moved service rather than a missing parcel.
  throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
}

/** A step's time: an instant when the API states its offset, else its wall clock. */
function when(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  if (value === null || value === undefined || value === '') return null;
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

function place(value: unknown): string {
  const name = clean(value, 120);
  return NO_PLACE.test(name) ? '' : name;
}

/** The parcel's history, newest first, each step under the form's label for its status code. */
function history(parcel: Record<string, unknown>): CarrierEvent[] {
  const rows = parcel.status_history ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_STEPS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step`);
    const code = clean(row.status, 60).toLowerCase();
    const at = when(row.created_at);
    if (!code || !at) continue;
    const description = karibuLabel(code);
    const location = place(row.location);
    const key = JSON.stringify([at, code, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = karibuStage(code);
    events.push({ ...at, description, ...(location ? { location } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  return events.sort((a, b) => order(b) - order(a));
}

/** The parcel the tracker returned for the number, bound to that number. */
export function parseKaribuReply(body: string, raw: string): CarrierResult {
  const number = normalizeKaribuNumber(raw);
  const reply = json(body);
  if (notFound(reply)) throw new NotFoundError(PROVIDER);
  const parcel = isRecord(reply) && reply.success === true && isRecord(reply.data) ? reply.data : null;
  const asked = parcel ? clean(parcel.tracking_id ?? parcel.parcel_id, 64) : '';
  if (!parcel || !asked) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel`);
  if (squeeze(asked).replace(/^#/, '') !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);

  const events = history(parcel);
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without dated steps`, { reason: 'listed' });
  const latest = events[0]!;
  const code = clean(parcel.current_status, 60).toLowerCase();
  // The parcel's own status says where it stands; the newest staged step stands in when it has no stage.
  const own = code ? karibuStage(code) : null;
  const town = place(parcel.to_location);
  const lead = leadingScan(events, statusMap);
  const stage = (own?.stage ?? lead?.stage) as Stage | undefined;
  const source = own ? own.source : lead?.stage_source ?? 'carrier_map';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: code ? karibuLabel(code) : latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(town ? { receiver_address: town } : {}),
    events,
  };
}
