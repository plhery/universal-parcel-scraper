import { carrierIdFromName } from '../../core/catalog/hints.js';
import { normalizeTrackingNumber, validTrackingNumber } from '../../core/detection/index.js';
import {
  ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError,
} from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/day.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { spaceshipStage, statusMap } from './status.js';

export const PROVIDER = 'spaceship';
// A shipment with its scans is a few kilobytes.
export const SPACESHIP_MAX_BYTES = 1024 * 1024;
/** The service the tracking page asks, with the number as the last part of the path. */
export const SPACESHIP_LOOKUP = 'https://pro-api.spaceshipapp.com/v1/shipment-tracking/';

// Spaceship opens a shipment by its own numbers and by the number of the carrier it was booked with.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
// Its answer for a number it holds no shipment under. A missing route answers 404 without it.
const NOT_FOUND = 'ERR_PRO_API_NOT_FOUND';
// Checks the Cloudflare proxy in front of the service could put in place of the reply.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|challenge-platform|<title>\s*(?:Just a moment|Attention Required)|Sorry, you have been blocked/i;
// "2026-12-24T18:01:54+08:00", or without an offset when the carrier gives none.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})(T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.\d{1,9})?(Z|[+-](?:0\d|1[0-4]):?[0-5]\d)?$/;
// The page shows a cancelled label as cancelled, in place of the scans.
const CANCELLED = new Set(['draft_cancelled', 'label_cancelled', 'label_cancel_requested']);
// "Shipment information received. Last mile tracking number: … – Last mile tracking carrier: …": how a scan names the
// carrier that delivers one of Spaceship's own parcels.
const LAST_MILE = /[\s.,;–—-]*\blast[- ]mile tracking number\s*:\s*([A-Z0-9]{6,40})\b(?:[\s.,;–—-]*last[- ]mile tracking carrier\s*:\s*([^\s.,;:][^.,;:]{1,60}?))?[\s.]*$/i;
const POUND_KG = 0.45359237;
const MAX_CHECKPOINTS = 500;

/** A number of letters and digits: Spaceship's own, or that of the carrier the shipment was booked with. */
export function normalizeSpaceshipNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Spaceship tracking numbers are letters and digits');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** An optional record; anything but a record or null is a changed reply. */
function record(value: unknown, name: string): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  return isRecord(value) ? value : invalid(`Spaceship returned an invalid ${name}`);
}

const numberOf = (value: unknown): string => typeof value === 'string' && value.length <= 64 ? normalizeTrackingNumber(value) : '';

/** Reads one reply of the service. A 404 is a missing shipment only under the service's own code for one. */
export function parseSpaceshipReply(status: number, contentType: string, body: string, raw: string): CarrierResult {
  if (REDIRECTS.has(status)) throw new TransportError(PROVIDER, 'Spaceship tracking moved', { status });
  if (!/^application\/json\b/i.test(contentType)) {
    if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Spaceship answered with a browser check', { status });
    if (status !== 200) throw new TransportError(PROVIDER, 'Spaceship tracking is unavailable', { status });
    return invalid('Spaceship answered with a page instead of its tracking reply');
  }
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch (error) {
    throw new SchemaError(PROVIDER, 'Spaceship returned a reply that is not JSON', { cause: error });
  }
  if (status === 200) return parseSpaceship(payload, raw);
  if (status === 404 && isRecord(payload) && payload.code === NOT_FOUND) {
    throw new NotFoundError(PROVIDER, 'Spaceship has no shipment under this number');
  }
  if (status === 403) throw new ChallengeError(PROVIDER, 'Spaceship refused the lookup', { status });
  throw new TransportError(PROVIDER, 'Spaceship tracking is unavailable', { status });
}

type Partner = Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'>;

/** The carrier under a name and number, other than the shipment's own; the number alone when no one carrier has the name. */
function partner(name: unknown, number: string, asked: string): Partner {
  const named = clean(name, 80);
  const carrier = named ? carrierIdFromName(named) : undefined;
  return {
    ...(carrier && carrier !== PROVIDER ? { delivery_carrier: carrier } : {}),
    ...(number !== asked && validTrackingNumber(number) ? { delivery_tracking_number: number } : {}),
  };
}

interface Scan { event: CarrierEvent; at: number | null; lastMile?: { number: string; name: string } }

/** One scan: its clock, words, place and sub-tag, and the delivering carrier its words may name. */
function scanOf(row: unknown): Scan {
  if (!isRecord(row)) return invalid('Spaceship returned an invalid scan');
  const message = clean(row.message, 500);
  if (!message) return invalid('Spaceship returned a scan without its wording');
  const clock = row.checkpointTime === null || row.checkpointTime === undefined ? null
    : typeof row.checkpointTime === 'string' ? CLOCK.exec(row.checkpointTime.trim()) ?? invalid('Spaceship returned an invalid scan clock')
      : invalid('Spaceship returned an invalid scan clock');
  const day = clock && (calendarDay(Number(clock[1]), Number(clock[2]), Number(clock[3])) ?? invalid('Spaceship returned an invalid scan clock'));
  const instant = clock?.[5] ? explicitOffsetTime(clock[0]) ?? invalid('Spaceship returned an invalid scan clock') : null;
  const lastMile = LAST_MILE.exec(message);
  const description = (lastMile && message.slice(0, lastMile.index).trim()) || message;
  const code = clean(row.subtag, 80) || clean(row.tag, 80);
  // As the page joins them, without a part that repeats the one before it.
  const location = [row.location, row.city, row.state, row.country].map((part) => clean(part, 120))
    .filter((part, index, parts) => part && part !== parts[index - 1]).join(', ');
  const staged = spaceshipStage(code || null, description);
  return {
    at: instant?.timestamp ?? null,
    ...(lastMile ? { lastMile: { number: lastMile[1]!.toUpperCase(), name: lastMile[2] ?? '' } } : {}),
    event: {
      ...(instant ? { time: instant.iso } : clock ? { local_time: `${day}${clock[4]}` } : {}),
      description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    },
  };
}

/** The scans newest first; the reply lists them oldest first. Clocks order them only when every one is an instant. */
function newestFirst(rows: readonly unknown[]): Scan[] {
  const scans = rows.map(scanOf).reverse();
  if (scans.every((scan) => scan.at !== null)) scans.sort((a, b) => b.at! - a.at!);
  const seen = new Set<string>();
  return scans.filter(({ event }) => {
    const key = JSON.stringify([event.time ?? event.local_time, event.provider_code, event.description, event.location]);
    return !seen.has(key) && Boolean(seen.add(key));
  });
}

/** Weight in kilograms, and the size when the shipment is one package. */
function measures(payload: Record<string, unknown>): Pick<CarrierResult, 'weight_kg' | 'dimensions_text'> {
  const factor = payload.totalWeightUnit === 'kg' ? 1 : payload.totalWeightUnit === 'lb' ? POUND_KG : 0;
  const weight = typeof payload.totalWeight === 'number' && payload.totalWeight > 0 ? Math.round(payload.totalWeight * factor * 1000) / 1000 : 0;
  const packages = Array.isArray(payload.packages) ? payload.packages.filter(isRecord) : [];
  const sides = packages.length === 1 ? [packages[0]!.length, packages[0]!.width, packages[0]!.height] : [];
  const unit = clean(packages[0]?.unit, 4);
  return {
    ...(weight > 0 ? { weight_kg: weight } : {}),
    ...(sides.length && sides.every((side) => typeof side === 'number' && side > 0) && /^(?:cm|in)$/.test(unit)
      ? { dimensions_text: `${sides.join(' × ')} ${unit}` } : {}),
  };
}

/**
 * The shipment of one of its numbers: `ssid`, the id Spaceship gives every shipment, or `trackingNumber`, that of the
 * carrier it was booked with, which is Spaceship itself for its own service. The seller's order reference and contact
 * details stay out.
 */
export function parseSpaceship(payload: unknown, raw: string): CarrierResult {
  const asked = normalizeSpaceshipNumber(raw);
  if (!isRecord(payload)) return invalid('Spaceship returned an invalid reply');
  const ssid = numberOf(payload.ssid), number = numberOf(payload.trackingNumber);
  if (!ssid && !number) return invalid('Spaceship returned a shipment without its numbers');
  if (asked !== ssid && asked !== number) throw new IndeterminateError(PROVIDER, 'Spaceship answered for another shipment');
  const tracking = record(payload.tracking, 'tracking record');
  const rows = tracking.checkpoints ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_CHECKPOINTS) return invalid('Spaceship returned an invalid scan list');
  const scans = newestFirst(rows), events = scans.map(({ event }) => event);

  const carrier = record(payload.carrier, 'carrier');
  const own = clean(carrier.slug, 60).startsWith(PROVIDER);
  const lastMile = record(tracking.lastMile, 'last mile');
  const last = numberOf(lastMile.trackingNumber), told = scans.find((scan) => scan.lastMile)?.lastMile;
  const handoff = last ? partner(lastMile.carrierName, last, asked) : told ? partner(told.name, told.number, asked)
    : own || !number ? {} : partner(carrier.name, number, asked);
  const cancelled = CANCELLED.has(clean(payload.status, 40));
  // A shipment without a scan is known, with no history yet.
  if (!events.length && !cancelled) {
    throw new NoHistoryError(PROVIDER, 'Spaceship lists the shipment without scans', { reason: 'listed', deliveryCarrier: handoff.delivery_carrier });
  }

  const lead = leadingScan(events, statusMap), newest = events[0];
  const stage = (cancelled ? 'exception' : lead?.stage) as Stage | undefined;
  const expected = CLOCK.exec(clean(tracking.expectedDeliveryDate, 40));
  const receiver = record(payload.receiverAddress, 'destination'), country = clean(receiver.country, 2).toUpperCase(), town = clean(receiver.city, 120);
  const service = clean(record(payload.carrierService, 'service').name, 80);
  const seller = payload.isTrackingPageCustomizable === true ? clean(record(payload.brandingConfig, 'branding').orgName, 120) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: cancelled ? 'carrier_map' : lead!.stage_source! } : {}),
    ...(!cancelled && lead?.provider_code ? { provider_code: lead.provider_code } : {}),
    last_status_text: cancelled ? 'Cancelled' : (lead ?? newest!).description!,
    last_update: newest?.time ?? null,
    ...(newest?.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: expected ? calendarDay(Number(expected[1]), Number(expected[2]), Number(expected[3])) : null,
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    ...(seller ? { sender_name: seller } : {}),
    ...(town ? { receiver_address: town } : {}),
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...(service ? { service_name: service } : {}),
    ...measures(payload),
    ...(own && number && number !== asked ? { canonical_tracking_number: number } : {}),
    ...handoff,
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
