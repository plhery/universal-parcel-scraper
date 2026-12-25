import { DateTime } from 'luxon';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { isBoxtalReference } from '../../core/detection/boxtal.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { isChronopostSender, isChronopostService } from '../chronopost/identity.js';
import { boxtalStage } from './status.js';

export const PROVIDER = 'Boxtal';
export const CARRIER = 'boxtal';
// A delivered booking of one parcel is under four kilobytes.
export const BOXTAL_MAX_BYTES = 512 * 1024;
const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
// Boxtal's state letter for a scan.
const STATE = /^[A-Z]$/;
// The collecting carrier's number beside its tracking link.
const PARTNER_NUMBER = /^[A-Z0-9]{6,40}$/;
// FedEx's kind of place where a site belongs: "FEDEX_FACILITY", "DELIVERY_LOCATION", "VEHICLE".
const PLACE_KIND = /^(?:VEHICLE|[A-Z]+(?:_[A-Z]+)+)$/;
// Boxtal's letter for a parcel left at a relay point, which its page labels "Livré au point relais".
const AT_RELAY = 'G';
// Chronopost's name of a relay point: its town, its country, then the shop, with the town once more or without.
const RELAY = /^(\S.*?) - [A-Z]{2} - (\S.*?)$/;
const MAX_PACKAGES = 50;
const MAX_LINES = 500;

/** A Boxtal reference, in capitals as the tracker needs it; anything else is not one Boxtal issues. */
export function normalizeBoxtalReference(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!isBoxtalReference(number)) {
    throw new InvalidInputError(PROVIDER, 'Boxtal references are ten digits, four letters, four letters or digits and a country code');
  }
  return number;
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Boxtal returned an invalid ${key}`);
  return clean(value, maxLength);
}

function list(row: Record<string, unknown>, key: string, max: number): Record<string, unknown>[] {
  const value = row[key];
  if (!Array.isArray(value) || value.length > max || !value.every(isRecord)) throw new SchemaError(PROVIDER, `Boxtal returned invalid ${key}`);
  return value;
}

/** Whether a reply is the tracker's answer for a reference it does not know. */
export function isUnknownReference(payload: unknown, reference: string): boolean {
  return isRecord(payload) && isRecord(payload.responseStatus) && payload.responseStatus.successful === false
    && payload.responseStatus.description === `The given tracking reference ${reference} could not be found.`
    && Array.isArray(payload.packageTrackings) && payload.packageTrackings.length === 0;
}

interface Scan { local: string; index: number; event: CarrierEvent }

function scan(line: Record<string, unknown>, index: number): Scan {
  const clock = text(line, 'trackingDate', 64);
  const parsed = WALL_CLOCK.test(clock) ? DateTime.fromISO(clock, { zone: 'UTC' }) : null;
  // UTC only checks the calendar fields; Luxon rolls 24:00:00 over, so only a clock that reads back unchanged is kept.
  if (!parsed?.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== clock) throw new SchemaError(PROVIDER, 'Boxtal returned an invalid event time');
  const state = text(line, 'boxtalState', 8);
  if (state && !STATE.test(state)) throw new SchemaError(PROVIDER, 'Boxtal returned an invalid state');
  // The collecting carrier's text and its detail, as the page joins them, else Boxtal's own.
  const description = [text(line, 'message'), text(line, 'description')].filter(Boolean).join(' - ') || text(line, 'boxtalMessage');
  if (!description) throw new SchemaError(PROVIDER, 'Boxtal returned an event without a text');
  const site = text(line, 'localization', 160);
  // Chronopost's scans name its services where a site belongs, "Web Services", or the sender.
  const location = isChronopostService(site) || isChronopostSender(description, site) || PLACE_KIND.test(site) ? '' : site;
  const staged = boxtalStage(state || null, description, line.boxtalSubStatus);
  const event: CarrierEvent = {
    // A label's row at exactly midnight carries the day it was made for, without an hour.
    local_time: clock.endsWith('T00:00:00') ? clock.slice(0, 10) : clock,
    description,
    ...(location ? { location } : {}),
    ...(state ? { provider_code: state } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  return { local: clock, index, event };
}

/** The collecting carrier its tracking link names, for the number beside it. The link carries the shipper's account, so it is not kept. */
function collectingCarrier(parcel: Record<string, unknown>, reference: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const number = normalizeTrackingNumber(text(parcel, 'carrierReference', 64)).toUpperCase();
  let url: URL;
  try {
    url = new URL(text(parcel, 'trackingUrl', 2_000));
  } catch {
    return {};
  }
  if (!['https:', 'http:'].includes(url.protocol) || !PARTNER_NUMBER.test(number) || number === reference) return {};
  if (!url.href.toUpperCase().includes(number)) return {};
  const partner = carrierIdFromPartner('', url.href);
  return partner && partner !== CARRIER && partner !== 'unknown' ? { delivery_carrier: partner, delivery_tracking_number: number } : {};
}

/** The shop a parcel waits at and its town, when the scan that left it there names one: Mondial Relay's names the town alone. */
function relayPoint(scan: CarrierEvent | undefined): string {
  const [, town = '', named = ''] = scan?.stage === 'ready_for_pickup' && scan.provider_code === AT_RELAY ? RELAY.exec(scan.location ?? '') ?? [] : [];
  const shop = named.endsWith(` - ${town}`) ? named.slice(0, -town.length - 3) : named;
  return shop && shop !== town ? `${shop}\n${town}` : '';
}

/**
 * Boxtal's tracking for one booking reference: a list of parcels, each with
 * the collecting carrier's code, its number and tracking link, and the scans
 * Boxtal received for it, newest first. Scan clocks are wall clocks with no
 * offset. A reference the tracker does not know gets HTTP 404 with a message
 * naming it, which the adapter reads before this.
 */
export function parseBoxtal(payload: unknown, raw: string): CarrierResult {
  const reference = normalizeBoxtalReference(raw);
  if (isUnknownReference(payload, reference)) throw new NotFoundError(PROVIDER);
  // A found booking's status is null, or a successful one, which Boxtal now sends.
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'Boxtal returned an invalid tracking reply');
  const status = payload.responseStatus;
  if (status !== null && !(isRecord(status) && status.successful === true && status.timeout !== true)) {
    throw new SchemaError(PROVIDER, 'Boxtal returned an invalid tracking reply');
  }
  const parcels = list(payload, 'packageTrackings', MAX_PACKAGES);
  if (!parcels.length) throw new IndeterminateError(PROVIDER, 'Boxtal returned no parcel for the booking');
  const lines: Record<string, unknown>[] = [];
  for (const parcel of parcels) {
    if (text(parcel, 'boxtalReference', 64).toUpperCase() !== reference) throw new IndeterminateError(PROVIDER, 'Boxtal answered for another booking');
    lines.push(...list(parcel, 'lines', MAX_LINES));
  }
  if (lines.length > MAX_LINES) throw new SchemaError(PROVIDER, 'Boxtal returned an oversized history');
  if (!lines.length) throw new NoHistoryError(PROVIDER);

  // Newest first; scans on one clock keep the reply's order, which lists the newest first.
  const seen = new Set<string>();
  const events = lines.map((line, index) => scan(line, index))
    .sort((a, b) => b.local.localeCompare(a.local) || a.index - b.index)
    .map(({ event }) => event)
    .filter((event) => {
      const key = JSON.stringify([event.local_time, event.description, event.location ?? null]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  // After a return's scan, the rounds, the wait at a relay point and the delivery are the way back to the sender. The
  // scans of several parcels are one list, so only a booking of one parcel tells which scans follow.
  const turned = parcels.length === 1 ? events.map((event) => event.provider_code).lastIndexOf('R') : -1;
  for (const event of events.slice(0, Math.max(turned, 0))) {
    if (event.stage) event.stage = returnLegStage(event.stage as Stage);
    event.provider_leg = 'return';
  }
  const newest = events[0]!;
  const current = events.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  const point = parcels.length === 1 ? relayPoint(current) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    // Only a booking of one parcel names one collecting carrier's number.
    ...(parcels.length === 1 ? collectingCarrier(parcels[0]!, reference) : {}),
    ...(point ? { pickup_point: point } : {}),
    events,
  };
}
