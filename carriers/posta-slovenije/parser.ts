import { DateTime } from 'luxon';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import { countryCode, countryTimeZone, explicitOffsetTime, isoTime, type ParsedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { hasSeveralClocks } from '../../places/zones.js';
import { isPostaSlovenijeNotice, postaSlovenijeStage, startsReturn } from './status.js';

export const PROVIDER = 'Pošta Slovenije';
// A long history is a few kilobytes.
export const POSTA_SLOVENIJE_MAX_BYTES = 512_000;

const MAX_ROWS = 500;
const MAX_EVENTS = 100;
const CODE = /^[A-Z0-9]{1,20}$/;
// The unit types of a post office and a parcel locker.
const POST_OFFICE = 99;
const LOCKER = 8;
const ENGLISH_REGIONS = new Intl.DisplayNames(['en'], { type: 'region' });
const HOME = 'SI';
const ZONE = 'Europe/Ljubljana';
// An office of exchange's UPU code: its country's two letters, three for its
// town and one more, such as SILJUA.
const EXCHANGE = /^([A-Z]{2})[A-Z]{3}[A-Z0-9]$/;
// UPU events by the side of the border they happen on: the origin post's up
// to its outward office of exchange, the destination post's from its inward
// office on. Transit offices' events always name their office.
const ORIGIN_EVENTS: ReadonlySet<string> = new Set(['EMA', 'EMB', 'EMC', 'EXA', 'EXB', 'EXC', 'EXD', 'EXX']);
const DESTINATION_EVENTS: ReadonlySet<string> = new Set(['EMD', 'EME', 'EMF', 'EMG', 'EMH', 'EMI',
  'EDA', 'EDB', 'EDC', 'EDD', 'EDE', 'EDF', 'EDG', 'EDH', 'EDX']);

/**
 * Pošta Slovenije tracks UPU S10 items: the ones it issues, which end in SI,
 * and the ones other posts hand it to deliver.
 */
export function normalizePostaSlovenijeNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Pošta Slovenije tracks S10 item codes');
}

/** The service's not-found reply names the number it looked for: "Record not found for Id '…'". */
export function isNotFoundReply(payload: unknown, number: string): boolean {
  if (!isRecord(payload) || payload.errorCode !== 'error.not.found') return false;
  const named = /\bId '([^']*)'/.exec(clean(payload.errorMessage, 200))?.[1];
  return named === undefined || named.trim().toUpperCase() === number;
}

interface Scan {
  readonly event: CarrierEvent;
  readonly at: number;
  readonly code: string;
  /** The scan's words without the reason in brackets. */
  readonly wording: string;
  /** The post office or parcel locker the scan names, with its address on the next line. */
  readonly point: string;
  /** The number of the Slovenian post office the scan names, none at a locker. */
  readonly office: string;
  readonly index: number;
  /** Who signed for a delivery, else who the scan says received it. */
  readonly signer: string;
  readonly recipient: string;
}

/** The scan's English heading, its detail line and the next step after a failed delivery, as the tracker lists them. */
function wordingOf(row: Record<string, unknown>): string {
  const parts = [clean(row.codeDescriptionEN, 300) || clean(row.codeDescriptionSI, 300),
    clean(row.codeDetailedDescriptionEN, 300), clean(row.nondeliveryActionEN, 300)]
    .map(part => part.replace(/[.\s]+$/, '')).filter(Boolean);
  return [...new Set(parts)].join('. ');
}

/** Why a delivery failed, in brackets after the scan's words. The service often gives the reason in Slovenian alone. */
function reasonOf(row: Record<string, unknown>): string {
  const reason = clean(row.nondeliveryReasonEN, 300) || clean(row.nondeliveryReasonSI, 300);
  return reason && ` (${reason.replace(/[.\s]+$/, '')})`;
}

/**
 * The post office or parcel locker a scan names, for one that waits there. A locker's address starts with its name. An
 * item not collected from its locker (V) waits at the post office of the scan's place, which comes without its address.
 */
function pointOf(row: Record<string, unknown>, place: string): string {
  const address = clean(row.pickupAddress, 300).replace(/\s+,/g, ',');
  if (row.unitType === LOCKER) return address.replace(/,\s*/, '\n');
  if (row.unitType === POST_OFFICE) return [clean(row.postalName, 120), address].filter(Boolean).join('\n');
  return clean(row.code, 40) === 'V' ? place : '';
}

/** The number of the post office an item waits at, when that is one of Pošta Slovenije's. */
function officeOf(row: Record<string, unknown>, country: string | null): string {
  const office = clean(row.postalId, 20);
  const named = row.unitType === POST_OFFICE || (row.unitType !== LOCKER && clean(row.code, 40) === 'V');
  return named && country === HOME && /^\d{4}$/.test(office) ? office : '';
}

/** The country an office of exchange's code names, when a scan's place is one. */
function exchangeCountry(postalId: unknown): string | null {
  const match = EXCHANGE.exec(clean(postalId, 20).toUpperCase());
  return match ? countryCode(match[1]) : null;
}

/**
 * Where a scan happened: the post office's name and its number, a postcode.
 * An office abroad named only by its postcode is placed in its country, and so
 * is an office of exchange, which comes without a name. In a country
 * of several clocks its code stays, for its town's airport to tell which
 * clock it keeps: USJFKA is by New York's JFK.
 */
function placeOf(row: Record<string, unknown>, country: string | null): string {
  const name = clean(row.postalName, 120);
  const office = clean(row.postalId, 20).toUpperCase();
  if (name) return country === HOME && /^\d{4}$/.test(office) ? `${name}, ${office}` : name;
  if (country && country !== HOME && /^\d{3,6}$/.test(office)) return `${office}, ${ENGLISH_REGIONS.of(country) ?? country}`;
  if (!country || exchangeCountry(office) !== country) return '';
  return country !== HOME && hasSeveralClocks(country) ? office : ENGLISH_REGIONS.of(country) ?? country;
}

/**
 * The country each scan happened in, or null when the reply cannot tell.
 * Pošta Slovenije's own scans carry its codes or its offices of exchange. A
 * foreign post's events reach it as UPU events, at that post's office of
 * exchange or at a post office named only by its foreign postcode; the second
 * kind is placed on its side of the border. The origin is the country of the
 * outward offices of exchange, else the one the S10 code names; the
 * destination the country of the inward offices, else Slovenia for an item
 * from abroad.
 */
function countriesOf(rows: readonly Record<string, unknown>[], number: string): { countries: (string | null)[]; inward: string | null } {
  const codes = rows.map(row => clean(row.code, 40));
  const offices = rows.map(row => exchangeCountry(row.postalId));
  const side = (events: ReadonlySet<string>): string | null | undefined => {
    const named = new Set(offices.filter((country, index): country is string => country !== null && events.has(codes[index]!)));
    return named.size > 1 ? null : [...named][0];
  };
  const outward = side(ORIGIN_EVENTS);
  const origin = outward === undefined ? countryCode(number.slice(-2)) : outward;
  const inward = side(DESTINATION_EVENTS);
  const destination = inward === undefined ? (origin && origin !== HOME ? HOME : null) : inward;
  return { inward: inward ?? null, countries: rows.map((_, index) => {
    const code = codes[index]!;
    return offices[index] ?? (ORIGIN_EVENTS.has(code) ? origin : DESTINATION_EVENTS.has(code) ? destination : HOME);
  }) };
}

/**
 * When a scan happened. The service labels every clock as UTC. Its own scans
 * are UTC instants. A foreign post's event carries that post's wall clock,
 * which the service reads as Ljubljana time, so it is read again in that
 * country's zone, or kept as a wall clock when the country keeps several or
 * is unknown.
 */
function clockOf(labeled: ParsedTime, country: string | null): Pick<CarrierEvent, 'time'> & { local_time?: string } {
  if (country === HOME) return { time: labeled.iso };
  const wall = DateTime.fromMillis(labeled.timestamp, { zone: ZONE }).toISO({ includeOffset: false, suppressMilliseconds: true })!;
  const zone = country ? countryTimeZone(country) : null;
  const placed = zone ? isoTime(wall, zone) : null;
  return placed ? { time: placed.iso } : { local_time: wall };
}

/** A parcel, and the number of the post office where it waits now, whose hours the reply leaves out. */
export interface PostaSlovenijeReading { result: CarrierResult; office?: string }

export const parsePostaSlovenije = (payload: unknown, rawNumber: string): CarrierResult => readPostaSlovenije(payload, rawNumber).result;

/**
 * The guest lookup's reply for one number: the parcel and its scans, oldest
 * first, each with a code, wording in Slovenian and English, a clock labelled
 * UTC and the post office it happened at, and on a delivery its signatory
 * and recipient. The scan's note, a code of Pošta Slovenije's own, the sender
 * and pickup codes are left out.
 */
export function readPostaSlovenije(payload: unknown, rawNumber: string): PostaSlovenijeReading {
  const number = normalizePostaSlovenijeNumber(rawNumber);
  const result = isRecord(payload) ? payload.result : undefined;
  if (!isRecord(result) || !isRecord(result.parcel)) throw new SchemaError(PROVIDER, 'Pošta Slovenije did not return a parcel');
  const parcel = result.parcel;
  if (typeof parcel.trackingNumber !== 'string' || parcel.trackingNumber.trim().toUpperCase() !== number) {
    throw new SchemaError(PROVIDER, 'Pošta Slovenije answered for a different parcel');
  }
  const rows = result.statuses ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Pošta Slovenije returned an invalid parcel history');
  if (!rows.every(isRecord)) throw new SchemaError(PROVIDER, 'Pošta Slovenije returned an invalid scan');
  // The inward office of exchange's country is the one the item is sent to; the issuer's own is where it left from.
  const { countries, inward } = countriesOf(rows, number);
  const destination = inward && inward !== number.slice(-2) ? inward : null;

  const scans: Scan[] = [];
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    const code = clean(row.code, 40);
    const at = explicitOffsetTime(row.statusDateTime);
    if (!CODE.test(code) || !at) throw new SchemaError(PROVIDER, 'Pošta Slovenije returned a scan without a code or clock');
    const place = placeOf(row, countries[index]!);
    const wording = wordingOf(row) || code;
    const event: CarrierEvent = { ...clockOf(at, countries[index]!), description: wording + reasonOf(row), provider_code: code,
      ...(place ? { location: place } : {}) };
    const identity = JSON.stringify(event);
    if (seen.has(identity)) return;
    seen.add(identity);
    const recipient = clean(row.recipient, 120);
    scans.push({ event, at: at.timestamp, code, wording, point: pointOf(row, place), office: officeOf(row, countries[index]!), index,
      signer: clean(row.signatory, 120) || recipient, recipient });
  });
  // Newest first, by the clock the service labels each scan with, as its
  // tracker orders them; scans at the same clock follow the reply's order, reversed.
  scans.sort((left, right) => right.at - left.at || right.index - left.index);

  // Oldest first: the scans after the item was sent back are its way back, which ends with its sender, and a notice
  // keeps the stage of the scan before it.
  let returning = false;
  let previous: Stage | undefined;
  for (const scan of [...scans].reverse()) {
    const description = scan.wording;
    if (isPostaSlovenijeNotice(scan.code)) {
      if (previous) Object.assign(scan.event, { stage: previous, stage_source: 'none' });
      continue;
    }
    const classified = postaSlovenijeStage(scan.code, description);
    if (startsReturn(scan.code, description)) returning = true;
    if (!classified) continue;
    Object.assign(scan.event, returning ? onReturnLeg(classified.stage) : { stage: classified.stage }, { stage_source: classified.source });
    previous = scan.event.stage as Stage;
  }
  const events = scans.map(scan => scan.event);

  if (!scans.length) return { result: summaryOf(parcel) };
  // A notice moves nothing: the newest other scan decides.
  const decider = scans.find(scan => !isPostaSlovenijeNotice(scan.code)) ?? scans[0]!;
  const stage = decider.event.stage as Stage | undefined;

  // The post office or locker an item waits at is its pickup point. A delivered item
  // was collected there when it waited there last before the delivery.
  const earlier = scans.slice(1);
  const waiting = stage === 'ready_for_pickup' ? decider
    : stage === 'delivered' && lastMovement(earlier.map(scan => scan.event)) === 'ready_for_pickup'
      ? earlier.find(scan => scan.event.stage === 'ready_for_pickup') : undefined;
  const point = waiting?.point ?? '';
  // Who signed for a delivery to the addressee; a delivery back to the sender is not theirs.
  const signer = stage === 'delivered' ? decider.signer : '';
  const recipient = stage === 'delivered' ? decider.recipient : '';

  const answer: CarrierResult = {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: decider.event.stage_source } : {}),
    last_status_text: decider.event.description!,
    last_update: decider.event.time ?? null,
    ...(typeof decider.event.local_time === 'string' ? { last_update_local: decider.event.local_time } : {}),
    expected_delivery: null,
    ...(stage === 'delivered' && decider.event.time ? { delivered_at: decider.event.time } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(destination ? { destination_country: destination } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(recipient ? { receiver_name: recipient } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
  return { result: answer, ...(stage === 'ready_for_pickup' && point && decider.office ? { office: decider.office } : {}) };
}

/** A parcel without scans: its own heading and the clock of its state. */
function summaryOf(parcel: Record<string, unknown>): CarrierResult {
  const wording = clean(parcel.codeDescriptionEN, 300) || clean(parcel.codeDescriptionSI, 300);
  if (!wording) throw new IndeterminateError(PROVIDER, 'Pošta Slovenije returned a parcel without a state or scans');
  const classified = classifyWording(wording, 'in_transit');
  const stage = classified.source === 'none' ? undefined : classified.stage;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: classified.source } : {}),
    last_status_text: wording,
    summary_only: true,
    last_update: explicitOffsetTime(parcel.currentStatusDateTime)?.iso ?? null,
    expected_delivery: null,
    events: [],
  };
}
