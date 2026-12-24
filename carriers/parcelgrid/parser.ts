/**
 * ParcelGrid's tracker, `GET escrowcourier.com/api/track?tracking=<number>`. Its tracking page's script reads the
 * parcel from `data`: its number (`trackingNo`), its status (`currentStatus`, a code and a label), the order, the
 * times of its main steps (`milestones`), its journey (`journey`, each a status code, a label, a title, a free
 * description, an offset `timestamp` and a branch) and its pickup station. A number it holds nothing for gets
 * HTTP 404 with the error code NOT_FOUND, and a number of another shape HTTP 400 with INVALID_TRACKING.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { parcelgridLabel, parcelgridStage, statusMap } from './status.js';

export const PROVIDER = 'ParcelGrid';
// A parcel's reply is a few kilobytes.
export const PARCELGRID_MAX_BYTES = 256 * 1024;
const MAX_SCANS = 200;
// The tracking page's own check: two to six letters, `#` and four to eight digits.
const NUMBER = /^([A-Z]{2,6})#?(\d{4,8})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha/i;
// The page's placeholders for a branch it does not know.
const NO_PLACE = /^(?:unknown|n\/?a|none|null|nil|unspecified|not\s*specified|-+|\.\.\.|tbd)$/i;
// The main steps' times, mirroring the journey rows of these codes, for a parcel without a journey.
const MILESTONES = [['bookedAt', 'pending'], ['receivedByEscrowAt', 'received_by_escrow'], ['dispatchedAt', 'in_transit'],
  ['readyForCollectionAt', 'ready_for_collection'], ['deliveredAt', 'delivered']] as const;

/** A ParcelGrid number as the tracker takes it: upper case, with its `#`. */
export function normalizeParcelgridNumber(raw: string): string {
  const match = typeof raw === 'string' && raw.length <= 40 ? NUMBER.exec(raw.toUpperCase().replace(/[\s-]+/g, '')) : null;
  if (!match) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are two to six letters, # and four to eight digits`);
  return `${match[1]}#${match[2]}`;
}

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
}

/** The error code of a refused lookup, as the page reads it: `error` itself or its `code`. */
function errorCode(reply: unknown): string {
  if (!isRecord(reply)) return '';
  const error = reply.error;
  return (typeof error === 'string' ? error : isRecord(error) ? clean(error.code, 40) : '').toUpperCase();
}

/** The tracker's answer to a lookup it refused, with HTTP 400 or 404. */
export function parseParcelgridRefusal(body: string, status: number): never {
  const code = errorCode(json(body));
  if (code === 'NOT_FOUND') throw new NotFoundError(PROVIDER);
  if (code === 'INVALID_TRACKING') throw new InvalidInputError(PROVIDER, `${PROVIDER} does not take this number`);
  // A 404 without the tracker's own code is a moved service rather than a missing parcel.
  throw new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
}

/** An instant the API states with its offset; null when the field is empty. */
function instant(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = explicitOffsetTime(value);
  if (!parsed) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid time`);
  return parsed.iso;
}

function place(value: unknown): string {
  const name = clean(value, 120);
  return NO_PLACE.test(name) ? '' : name;
}

function step(code: string, description: string, time: string, location = ''): CarrierEvent {
  const staged = parcelgridStage(code, description);
  return { time, description, ...(location ? { location } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
}

/**
 * The parcel's journey, newest first, each step under the label of its status code. Its title and description
 * are left out: titles restate the code ("Order status changed from in_transit to awaiting_handover") and
 * descriptions name the staff who scanned the parcel. A parcel without a journey gets its main steps' times.
 */
function history(parcel: Record<string, unknown>): CarrierEvent[] {
  const rows = parcel.journey ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_SCANS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid journey`);
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step`);
    const code = clean(row.status, 60).toLowerCase();
    const description = clean(row.label, 200) || clean(row.title, 200) || (code ? parcelgridLabel(code) ?? '' : '');
    const time = instant(row.timestamp);
    if (!description || !time) continue;
    const location = place(row.branch);
    const key = JSON.stringify([time, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(step(code, description, time, location));
  }
  const milestones = isRecord(parcel.milestones) ? parcel.milestones : {};
  if (!events.length) {
    for (const [field, code] of MILESTONES) {
      const time = instant(milestones[field]);
      if (time) events.push(step(code, parcelgridLabel(code)!, time));
    }
  }
  return events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
}

/** The pickup station the parcel is collected from: its name, then its address and town on the following lines. */
function pickupPoint(parcel: Record<string, unknown>): string {
  const station = place(parcel.pickupStation);
  if (!station) return '';
  const lines = [station, place(parcel.pickupAddress), place(parcel.pickupTown)].filter(Boolean);
  return [...new Set(lines)].join('\n');
}

/** The parcel the tracker returned for the number, bound to that number. */
export function parseParcelgridReply(body: string, raw: string): CarrierResult {
  const number = normalizeParcelgridNumber(raw);
  const reply = json(body);
  if (errorCode(reply) === 'NOT_FOUND') throw new NotFoundError(PROVIDER);
  const parcel = isRecord(reply) && isRecord(reply.data) ? reply.data : null;
  if (!isRecord(reply) || reply.success !== true || !parcel || typeof parcel.trackingNo !== 'string') {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid parcel`);
  }
  if (clean(parcel.trackingNo, 40).toUpperCase().replace(/\s+/g, '') !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  }

  const events = history(parcel);
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the parcel without dated steps`, { reason: 'listed' });
  const current = isRecord(parcel.currentStatus) ? parcel.currentStatus : {};
  const code = (clean(current.code, 60) || clean(parcel.status, 60)).toLowerCase();
  const label = clean(current.label, 120) || (code ? parcelgridLabel(code) ?? '' : '');
  // The parcel's own status says where it stands; the newest staged step stands in when it has no stage.
  const own = code || label ? parcelgridStage(code, label) : null;
  const lead = leadingScan(events, statusMap);
  const stage = (own?.stage ?? lead?.stage) as Stage | undefined;
  const source = own ? own.source : lead?.stage_source ?? 'carrier_map';
  const latest = events[0]!;
  const milestones = isRecord(parcel.milestones) ? parcel.milestones : {};
  const delivered = stage === 'delivered' ? instant(milestones.deliveredAt) : null;
  const pickup = pickupPoint(parcel);
  const customer = isRecord(parcel.order) ? place(parcel.order.customerName) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: label || latest.description!,
    last_update: latest.time!,
    expected_delivery: null,
    ...(customer ? { receiver_name: customer } : {}),
    ...(pickup ? { pickup_point: pickup } : {}),
    ...(delivered ? { delivered_at: delivered } : {}),
    events,
  };
}
