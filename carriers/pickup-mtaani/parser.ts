/**
 * Pickup Mtaani's tracking page asks `api.pickupmtaani.com/api/track/<code>` for a package code or
 * tracking id, without a key. A found package comes back with `success` and `packageDetails`: its
 * service (`category`, or `type`), its `state`, and its rows under `tracks.descriptions`, each a
 * `state`, a `time` and a sentence. A code it does not hold is HTTP 404 with `type: "not_found"`;
 * HTTP 409 is a code that matches more than one package.
 *
 * The rows' sentences name the seller, the recipient and riders, and one carries the release code
 * that frees the parcel at its pickup point. The reader words each row as the page words its
 * state and keeps no sentence. It keeps the pickup point's name, which the page shows, the
 * seller's, the estate a door-to-door parcel goes to, and the release code while the parcel waits.
 */
import { validatePickupMtaaniTrackingUrl } from '../../core/catalog/urls.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { isMtaaniReturning, pickupMtaaniState, statusMap, type PickupMtaaniService } from './status.js';

export const PROVIDER = 'Pickup Mtaani';
export const PICKUP_MTAANI_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 200;
// Package codes such as PUM-AGN-STR-C0jaQ, whose letters keep their case, or a numeric tracking id.
const NUMBER = /^(?=.*\d)[A-Za-z0-9][A-Za-z0-9-]{3,59}$/;
// Milliseconds since 1970 between 2000 and 2100.
const EPOCH_MS = [946_684_800_000, 4_102_444_800_000] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// A JavaScript date string: "Sat Sep 14 2024 08:47:59 GMT+0300 (East Africa Time)".
const JS_DATE = /^[A-Z][a-z]{2} ([A-Z][a-z]{2}) (\d{2}) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT([+-]\d{2})(\d{2})(?: \([^)]{1,60}\))?$/;
// The row that tells the recipient their release code.
const RELEASE_CODE = /\brelease code\b/i;
// The code itself, "Release code 0000 has been sent to …": letters and digits, one of them a digit.
const CODE_VALUE = /\brelease code\s*(?:is|:)?\s+(?=[A-Z]*\d)([A-Z\d]{3,12})\b/i;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const nameOf = (value: unknown) => (isRecord(value) ? text(value.name, 120) : '');

/** A Pickup Mtaani package code or tracking id, trimmed. */
export function normalizePickupMtaaniNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 120 ? raw.trim() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} codes are 4 to 60 letters, digits and hyphens`);
  return number;
}

/**
 * The code to ask: the tracking link's, which keeps its letter case, else the number, with the hyphens
 * of a code written without them put back.
 */
export function pickupMtaaniCode(raw: string, trackingUrl?: string | null): string {
  const number = normalizePickupMtaaniNumber(raw);
  if (trackingUrl) {
    try {
      return new URL(validatePickupMtaaniTrackingUrl(trackingUrl, number)).searchParams.get('package')!;
    } catch (cause) {
      throw new InvalidInputError(PROVIDER, cause instanceof Error ? cause.message : `Invalid ${PROVIDER} tracking link`);
    }
  }
  const joined = /^PUM([A-Z]{3})([A-Z]{3})([A-Z0-9]{5})$/.exec(number);
  return joined ? `PUM-${joined[1]}-${joined[2]}-${joined[3]}` : number;
}

/** Whether a code in capitals may have lost small letters: its last group has letters. */
export function pickupMtaaniCaseLost(code: string): boolean {
  return !/[a-z]/.test(code) && /[A-Z]/.test(code.slice(code.lastIndexOf('-') + 1));
}

/** A row's instant: milliseconds since 1970, or a date string with its offset. */
function readTime(value: unknown): { iso: string; at: number } | null {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < EPOCH_MS[0] || value > EPOCH_MS[1]) return null;
    return { iso: new Date(value).toISOString().replace('.000Z', 'Z'), at: value };
  }
  const raw = text(value, 80);
  const js = JS_DATE.exec(raw);
  const month = js ? MONTHS.indexOf(js[1]!) + 1 : 0;
  const iso = js ? `${js[3]}-${String(month).padStart(2, '0')}-${js[2]}T${js[4]}:${js[5]}:${js[6]}${js[7]}:${js[8]}` : raw;
  if (js && !month) return null;
  const instant = explicitOffsetTime(iso);
  return instant ? { iso: instant.iso, at: instant.timestamp } : null;
}

/** The service the page words the states for. */
function serviceOf(category: string): PickupMtaaniService {
  if (category === 'agent' || category === 'shelf') return 'point';
  return category === 'courier' || category === 'errand' ? 'courier' : 'door';
}

/** The pickup point the parcel goes to: the agent's business, then the area the page names it by. */
function pickupPoint(details: Record<string, unknown>, category: string): string {
  const receiver = details.agents_details_agent_agent_sent_packages_receieverAgentID_idToagents_details
    ?? (category === 'shelf' ? details.agents_details : undefined);
  if (!isRecord(receiver)) return '';
  return [...new Set([text(receiver.business_name, 120), nameOf(receiver.agent_locations)].filter(Boolean))].join('\n');
}

/** The reply's error, as the page reads it: not found, ambiguous, or anything else. */
export function readPickupMtaaniError(status: number, body: string): never {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    reply = null;
  }
  const kind = isRecord(reply) ? reply.type : undefined;
  if ((status === 404 || status === 410) && (kind === 'not_found' || kind === undefined)) throw new NotFoundError(PROVIDER);
  if (status === 409) throw new IndeterminateError(PROVIDER, `${PROVIDER} matched the code to more than one package`);
  throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the code up`);
}

/** The package's rows, newest first, worded and staged by their states. */
export function parsePickupMtaaniReply(body: string, raw: string): CarrierResult {
  const number = normalizePickupMtaaniNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.success === false) throw new IndeterminateError(PROVIDER, `${PROVIDER} could not look the code up`);
  const details = reply.packageDetails;
  if (!isRecord(details)) throw new SchemaError(PROVIDER, `${PROVIDER} returned a package without its details`);
  // The page names the package by its receipt, else its tracking code: one of them must be the code asked.
  const names = [details.receipt_no, details.trackId, details.track_id].map((value) => text(value, 80)).filter(Boolean);
  if (!names.some((name) => normalizeTrackingNumber(name) === normalizeTrackingNumber(number))) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another package`);
  }
  const category = text(details.category, 40) || text(details.type, 40);
  const service = serviceOf(category);
  const tracks = [reply.tracks, details.agent_package_tracks, details.door_step_package_tracks, details.erand_package_tracks,
    details.rent_shelf_package_tracks, details.express_delivery_tracks].find(isRecord);
  const rows = tracks?.descriptions ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned a package without its rows`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const at = new Map<CarrierEvent, number>();
  let releaseCode = '';
  for (const row of rows) {
    if (!isRecord(row)) continue;
    // The page reads a row's sentence from `desc`, else `descriptions`.
    const sentence = text(row.desc, 500) || text(row.descriptions, 500);
    if (RELEASE_CODE.test(sentence)) {
      releaseCode = CODE_VALUE.exec(sentence)?.[1] ?? releaseCode;
      continue;
    }
    const state = text(row.state, 60);
    const time = readTime(row.time);
    if (!state || !time) throw new SchemaError(PROVIDER, `${PROVIDER} returned a row without its state or time`);
    const worded = pickupMtaaniState(state, service);
    const description = worded?.wording ?? state;
    const key = JSON.stringify([time.iso, state]);
    if (seen.has(key)) continue;
    seen.add(key);
    const event: CarrierEvent = { time: time.iso, description, provider_code: state,
      ...(worded?.stage ? { stage: worded.stage, stage_source: 'carrier_map' } : {}),
      ...(isMtaaniReturning(state) ? { return_state: 'under_way' as const } : {}) };
    at.set(event, time.at);
    events.push(event);
  }
  if (!events.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned a package without rows`);

  // The page lists the rows oldest first; for one instant, the later row in the reply is the newer.
  const position = new Map(events.map((event, index) => [event, index]));
  events.sort((a, b) => at.get(b)! - at.get(a)! || position.get(b)! - position.get(a)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const point = service === 'point' ? pickupPoint(details, category) : '';
  const seller = nameOf(details.businesses);
  const estate = service === 'door' ? nameOf(details.doorstep_destination) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: latest.provider_code!,
    last_status_text: latest.description!,
    last_update: latest.time!,
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    ...(seller ? { sender_name: seller } : {}),
    ...(estate ? { receiver_address: estate } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(service === 'point' && stage === 'ready_for_pickup' && releaseCode ? { pickup_code: releaseCode } : {}),
    expected_delivery: null,
    events,
  };
}
