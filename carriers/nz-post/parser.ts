import { DateTime } from 'luxon';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import type { Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { countryTimeZone, explicitOffsetTime, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { locatePlace, placeTimeZone } from '../../places/index.js';
import { trackingPlace } from '../../places/trackingLocation.js';
import { mainZone } from '../../places/zones.js';
import { isNzPostPlaceholderLocation, withoutContactLink } from './identity.js';
import { classifyNzPostStatus, DELAYED, RETURNED_TO_ORIGIN } from './status.js';

// Courier labels add a three-letter depot, three digits and a two-letter suffix
// to sixteen digits. The tracker answers the whole label, not the digits alone.
const LABEL = /^\d{16}[A-Z]{3}\d{3}[A-Z]{2}$/;

export function normalizeNzPostNumber(raw: string): string {
  const number = raw.toUpperCase().replace(/\s/g, '');
  if (!/^\d{20}$/.test(number) && !LABEL.test(number) && !isValidS10TrackingNumber(number)) {
    throw new InvalidInputError('nz-post', 'NZ Post requires a domestic parcel barcode, courier label or valid postal tracking number');
  }
  return number;
}

function clock(value: unknown): Pick<CarrierEvent, 'time'> & Record<string, string> {
  if (value != null && typeof value !== 'string') throw new SchemaError('nz-post', 'NZ Post returned an invalid clock field');
  const raw = clean(value, 64);
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/i.test(raw)
    ? explicitOffsetTime(raw) : null;
  if (iso) return { time: iso.iso };
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/.test(raw)) {
    const parsed = DateTime.fromISO(raw, { zone: 'UTC' });
    const local = parsed.isValid ? parsed.toISO({ includeOffset: false, suppressMilliseconds: true }) : null;
    if (local) return { local_time: local };
  }
  return raw ? { provider_time_text: raw } : {};
}

const INTERNATIONAL_DEPARTURE = '5007';
const PENDING_CLEARANCE = '5057';
const AUTHORITY_TO_LEAVE = '203';
/** An airline's scan, "In transit with airline": 5064, or a 528x code (5280 to 5285 seen on an EMS item). */
const AIRLINE = /^(?:5064|528\d)$/;
/** NZ Post's own scans of an item from abroad: its arrival, the border clearance pending, the border agency, its hold and the presentation to it. */
const ARRIVED = new Set(['5015', '5057', '5016', '5019', '5208']);

/**
 * Offices of exchange abroad whose depot name holds no country: Poste Italiane's
 * international exchange centre in Milan receives mail for Italy.
 */
const EXCHANGES = new Map([['MILANO CSI', 'IT']]);

/** A scan abroad: its index in the source and the country its depot names, if any but New Zealand. */
interface Abroad { index: number; country: string | null; depot: string; wall: string | null }

/**
 * NZ Post reads the wall clock of a scan abroad as New Zealand's: a Guangzhou
 * customs scan at 12:47 local came as 00:47Z, 12:47 in Auckland, and UPU
 * dates it 12:47 at the Guangzhou office of exchange (checked 2026-10-10). So
 * does the posting it relays on an item from abroad: China Post's acceptance
 * at 14:51 in Guiyang came as 01:51Z, 14:51 in Auckland (checked 2026-10-31).
 * So do a courier parcel's hand-over to the airline and its flight from abroad,
 * whose wall clock is the airport's.
 * Its own scans are right: an Auckland departure at 13:55 local came as 01:55Z.
 * So a scan abroad gets its wall clock back on Auckland's.
 */
function abroadWall(clocked: ReturnType<typeof clock>): string | null {
  return clocked.time ? DateTime.fromISO(clocked.time, { setZone: true }).setZone('Pacific/Auckland')
    .toISO({ includeOffset: false, suppressMilliseconds: true }) : null;
}

/**
 * The clock of a scan abroad: that of the country its depot names, else, a
 * guess, of the country the nearest earlier scan on the same leg names, an
 * airline's included ("China"), else the nearest later one's, else the
 * fallback's. After an item's departure from New Zealand all of them are the
 * destination post's or the flight's to it; a transit hub's country can be
 * wrong, but Hong Kong, Singapore and China keep one clock. Before an item
 * from abroad leaves its origin, the fallback is the post that issued its
 * number. In a country of several clocks it is that of the town the depot
 * names there, else the one most of the country lives on. Null when no country
 * is named: the scan keeps NZ Post's Auckland reading, the last guess.
 */
function abroadZone(scans: readonly Abroad[], position: number, fallback: string | null = null): string | null {
  const country = scans[position]!.country ?? scans.slice(0, position).reverse().find(other => other.country)?.country
    ?? scans.slice(position + 1).find(other => other.country)?.country ?? fallback;
  if (!country) return null;
  const only = countryTimeZone(country);
  if (only) return only;
  const { depot } = scans[position]!;
  const place = depot ? locatePlace(depot, { countries: [country] }) : null;
  return (place?.country === country ? placeTimeZone(place) : null) ?? mainZone(country);
}

/** What NZ Post writes for the signer when nobody signed, and its page reads so: the authority to leave, "ACP000 ATL", or a photo, "# PHOTO". */
const UNSIGNED = /(?:^| )(?:ATL|PHOTO)$/;

/** Who signed, by name: neither a dash nor a link to the signature's picture. */
function person(value: unknown): string {
  const name = clean(value, 121);
  return name.length <= 120 && /\p{L}/u.test(name) && !/^(?:https?:|data:|\/|n\/a$)/i.test(name) && !UNSIGNED.test(name) ? name : '';
}

/** The scans whose longer description says who took the parcel, where it was left or waits, or why it was not delivered. */
const EXPLAINED: ReadonlySet<string> = new Set(['delivered', 'exception', 'failed_attempt', 'ready_for_pickup']);

export function parseNzPost(payload: unknown, number: string): CarrierResult {
  const requested = normalizeNzPostNumber(number);
  if (!isRecord(payload) || typeof payload.success !== 'boolean' || !Number.isInteger(payload.status_code)) throw new SchemaError('nz-post');
  if (payload.success !== true) throw new IndeterminateError('nz-post', 'NZ Post did not complete the lookup');
  if (!Array.isArray(payload.results) || payload.results.length > 100 || !payload.results.every(isRecord)) throw new SchemaError('nz-post');
  if (!payload.results.length) throw new IndeterminateError('nz-post', 'NZ Post returned no parcel result');
  if (payload.results.length !== 1 || typeof payload.results[0]!.tracking_reference !== 'string'
    || payload.results[0]!.tracking_reference.trim().toUpperCase() !== requested) {
    throw new SchemaError('nz-post', 'NZ Post did not return one exact parcel reference');
  }
  const item = payload.results[0]!;
  if (item.errors !== undefined) {
    if (!Array.isArray(item.errors) || !item.errors.every(isRecord)) throw new SchemaError('nz-post');
    if (item.errors.length) {
      const error = item.errors[0]!;
      if (payload.status_code === 2 && item.errors.length === 1 && !Object.hasOwn(item, 'tracking_events')
        && error.code === 400002 && error.message === 'Invalid parameter(s)'
        && error.details === 'No data found for this Tracking Reference') throw new NotFoundError('nz-post');
      throw new IndeterminateError('nz-post', 'NZ Post returned an unrecognized tracking error');
    }
  }
  if (payload.status_code !== 1) throw new IndeterminateError('nz-post', 'NZ Post returned an incomplete lookup');
  if (!Array.isArray(item.tracking_events) || item.tracking_events.length > 500) throw new SchemaError('nz-post');
  // On an item NZ Post sends abroad, the scans after its international
  // departure happen abroad, but for an airline's, whose clock was not checked,
  // and one whose depot names New Zealand. On an item from abroad, so do the
  // origin post's scans until its international departure, unless the item is
  // already in New Zealand. A courier number names no post, so on a parcel
  // under one only a depot that names another country tells a scan abroad.
  // The source lists the oldest first.
  const outbound = /^[A-Z]{2}\d{9}NZ$/.test(requested);
  const issuer = !outbound && /^[A-Z]{2}\d{9}[A-Z]{2}$/.test(requested) ? requested.slice(-2) : null;
  const courier = !outbound && !issuer;
  let departed = false;
  let leaving = issuer !== null;
  const afterDeparture: Abroad[] = [];
  const beforeDeparture: Abroad[] = [];
  let signer = '';
  const projected = item.tracking_events.map((raw, index): CarrierEvent => {
    if (!isRecord(raw)) throw new SchemaError('nz-post');
    const status = clean(raw.status, 300);
    const code = clean(raw.edifact_code, 40);
    if (!status || !code) throw new SchemaError('nz-post', 'NZ Post returned an incomplete scan');
    const depot = clean(raw.depot_name, 160);
    // Border clearance pending is a note made before the item reaches the office of exchange it names: the item is
    // still on its way there, so the note keeps that stage as a notice and names no place.
    const pending = code === PENDING_CLEARANCE;
    const location = pending || isNzPostPlaceholderLocation(depot) ? '' : depot;
    const mapped = classifyNzPostStatus(code);
    const country = location ? trackingPlace(location).country ?? EXCHANGES.get(location.toUpperCase()) ?? null : null;
    // The longer description follows the short status in brackets: "Delivered (Signed for by …)".
    const detail = EXPLAINED.has(mapped?.stage ?? '') || code === DELAYED || code === AUTHORITY_TO_LEAVE
      ? clean(typeof raw.description === 'string' ? withoutContactLink(raw.description) : '', 500) : '';
    const description = /\p{L}/u.test(detail) && !status.toLowerCase().includes(detail.toLowerCase()) ? `${status} (${detail})` : status;
    if (mapped?.stage === 'delivered') {
      signer = (isRecord(raw.signed_by) ? person(raw.signed_by.name) : '') || person(/^signed for by:? ([^.]+)/i.exec(detail)?.[1]) || signer;
    } else if (mapped && !AIRLINE.test(code)) {
      // The parcel moved on, went on another round or waited again: whoever signed before did not take the next delivery.
      signer = '';
    }
    const clocked = clock(raw.date_time);
    if (departed && country !== 'NZ') {
      afterDeparture.push({ index, country, depot: location, wall: AIRLINE.test(code) ? null : abroadWall(clocked) });
    }
    if (outbound && code === INTERNATIONAL_DEPARTURE) departed = true;
    if (leaving && (country === 'NZ' || ARRIVED.has(code))) leaving = false;
    if (leaving || (courier && country && country !== 'NZ')) {
      beforeDeparture.push({ index, country, depot: location, wall: AIRLINE.test(code) ? null : abroadWall(clocked) });
    }
    if (code === INTERNATIONAL_DEPARTURE) leaving = false;
    return { ...clocked, description, provider_code: code,
      ...(location ? { location } : {}), ...(mapped ? { stage: mapped.stage } : {}), ...(pending ? { stage_source: 'none' as const } : {}) };
  });
  // A scan nothing places keeps NZ Post's Auckland reading, the last guess:
  // hours off, but the reply keeps its instant.
  let guessed = false;
  for (const [leg, fallback] of [[afterDeparture, null], [beforeDeparture, issuer]] as const) {
    leg.forEach((scan, position) => {
      // An airline's scan only lends its country: its clock was not checked.
      if (!scan.wall) return;
      const zone = abroadZone(leg, position, fallback);
      const placed = zone ? isoTime(scan.wall, zone) : null;
      if (placed) projected[scan.index] = { ...projected[scan.index]!, time: placed.iso };
      else guessed = true;
    });
  }
  if (!projected.length) throw new IndeterminateError('nz-post', 'NZ Post returned no parcel history');
  // The consumer client treats the last source row as current. Preserve that
  // order if any clock is unresolved, or only guessed, instead of promoting an
  // older dated row: a guessed clock can fall hours behind one placed abroad.
  projected.reverse();
  if (!guessed && projected.every(event => event.time)) projected.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  const seen = new Set<string>();
  const events = projected.filter(event => {
    const key = JSON.stringify(event);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  // Oldest first: the receiver's authority to leave the parcel is a notice, no scan, so it keeps the stage of the scan
  // before it, with no source of its own, and does not stand for the parcel's status. Nor does a flight the airline
  // reports days after the delivery.
  // The scans after "Returned to origin" are the way back to its sender.
  let previous: CarrierEvent['stage'];
  let returning = false;
  const notices = new Set<CarrierEvent>();
  for (const event of [...events].reverse()) {
    if (returning) Object.assign(event, { provider_leg: 'return', ...(event.stage ? { stage: returnLegStage(event.stage as Stage) } : {}) });
    returning ||= event.provider_code === RETURNED_TO_ORIGIN;
    if (event.provider_code === AUTHORITY_TO_LEAVE || (previous === 'delivered' && AIRLINE.test(event.provider_code!))) {
      notices.add(event);
      if (previous) Object.assign(event, { stage: previous, stage_source: 'none' });
    } else if (event.stage) previous = event.stage;
  }
  const latest = events[0]!;
  const scanned = events.find(event => !notices.has(event)) ?? latest;
  const mapped = classifyNzPostStatus(scanned.provider_code!);
  const current = mapped && scanned.provider_leg === 'return' ? { status: 'exception' as const, stage: returnLegStage(mapped.stage) } : mapped;
  return { status: current?.status ?? 'unknown', ...(current ? { current_stage: current.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}), expected_delivery: null,
    ...(current?.stage === 'delivered' && scanned.time ? { delivered_at: scanned.time } : {}),
    ...(current?.stage === 'delivered' && signer ? { signed_by: signer } : {}), events: events.slice(0, 100) };
}
