/**
 * QTrack's tracking reply, `POST api.qtrack.io/api/tracking/details/{number}`, which its tracking
 * page reads without a key. A shipment's reply names its `tracking_number`, a `status` code and its
 * `shipping_table`, newest first, each event a `date` with its offset, a `message`, a `location`
 * and an `event_status` code. A number QTrack does not hold gets HTTP 400 with error type
 * `TrackingNotFound`, the type the page's script reads as not found.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { qtrackStage } from './status.js';

export const PROVIDER = 'QTrack';
export const CARRIER = 'qtrack';
export const TIMEZONE = 'UTC';
// A long history is a few kilobytes.
export const QTRACK_MAX_BYTES = 512 * 1024;

// The page's form keeps letters, digits and hyphens; the facade drops the hyphens.
const NUMBER = /^[A-Z0-9]{4,40}$/;
const NOT_FOUND = 'TrackingNotFound';
const CODE = /^[A-Za-z][A-Za-z ]{0,40}$/;
// A place is a state's code and a postcode, which only the parcel's owner reads (core/status/private.ts). "BE" before five
// digits is Berlin, not Belgium, whose postcodes have four: a town of its own, which stands without the postcode.
const BERLIN = /^BE, \d{5}$/;
const MAX_EVENTS = 300;
const CHALLENGE = /<html|cf-turnstile|captcha|Just a moment|Access Denied|Attention Required/i;

type Json = Record<string, unknown>;
const record = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A QTrack number: four to forty letters and digits, upper-cased. */
export function normalizeQtrackNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.replace(/[\s.-]+/g, '').toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'QTrack numbers are four to forty letters and digits');
  return number;
}

function readJson(text: string): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    if (CHALLENGE.test(text.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'QTrack answered with a browser check');
    throw new SchemaError(PROVIDER, 'QTrack returned an invalid reply');
  }
}

function readCode(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !CODE.test(value)) throw new SchemaError(PROVIDER, 'QTrack returned an invalid status');
  return value;
}

function readEvent(entry: unknown, index: number): { index: number; at: number; stage?: Stage; event: CarrierEvent } {
  if (!record(entry)) throw new SchemaError(PROVIDER, 'QTrack returned an invalid event');
  const time = explicitOffsetTime(entry.date);
  const description = clean(entry.message, 300);
  if (!time || !description) throw new SchemaError(PROVIDER, 'QTrack returned an invalid event');
  const code = readCode(entry.event_status);
  const stage = code ? qtrackStage(code) : undefined;
  const location = clean(entry.location, 120).replace(BERLIN, 'Berlin');
  return { index, at: time.timestamp, ...(stage ? { stage } : {}), event: {
    time: time.iso,
    description,
    ...(location ? { location } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(stage ? { stage, stage_source: 'carrier_map' } : {}),
  } };
}

/** QTrack's reply for one number, with its HTTP status. */
export function parseQtrack(text: string, raw: string, status = 200): CarrierResult {
  const number = normalizeQtrackNumber(raw);
  const body = readJson(text);
  if (!record(body)) throw new SchemaError(PROVIDER, 'QTrack returned an unexpected reply');
  if (status === 400) {
    if (body.error_type === NOT_FOUND) throw new NotFoundError(PROVIDER, 'QTrack does not hold this number');
    throw new TransportError(PROVIDER, 'QTrack refused the request', { status });
  }
  if (status !== 200) throw new SchemaError(PROVIDER, 'QTrack returned an unexpected reply');
  const shown = typeof body.tracking_number === 'string' ? body.tracking_number.replace(/[\s-]+/g, '').toUpperCase() : '';
  if (!shown) throw new SchemaError(PROVIDER, 'QTrack returned a reply without the number asked');
  if (shown !== number) throw new IndeterminateError(PROVIDER, 'QTrack answered for another number');

  const table = body.shipping_table ?? [];
  if (!Array.isArray(table) || table.length > MAX_EVENTS) throw new SchemaError(PROVIDER, 'QTrack returned a shipment without its history');
  // Newest first; events of one instant keep the reply's order.
  const entries = table.map(readEvent).sort((left, right) => right.at - left.at || left.index - right.index);
  const events = entries.map(({ event }) => event);
  const code = readCode(body.status);
  const current = (code ? qtrackStage(code) : undefined) ?? entries.find((entry) => entry.stage)?.stage;
  const newest = events[0];
  return {
    status: current ? languageStageStatus(current) : 'unknown',
    ...(current ? { current_stage: current, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest?.description ?? null,
    last_update: newest?.time ?? null,
    expected_delivery: null,
    timezone: TIMEZONE,
    ...(newest ? {} : { summary_only: true }),
    events,
  };
}
