/**
 * Spediamo's tracker. The tracking page at spediamo.it/ext/tracking asks
 * `GET api.spediamo.it/v1/shipments/tracking?code=<code>` for one shipment, by Spediamo's own code in its
 * hyphenated groups. A shipment it holds answers HTTP 200 with the code, the shipment's
 * status, the courier it is booked with (`courier`, a key such as `SDA` or `BRT`) and the courier's waybill
 * (`trackingNumber`), the day it is expected (`expectedDeliveryDate`), the collection's dates and booking code,
 * and the scans newest first (`tracking`: a
 * day `date` as `{value, localizedValue}`, a `time`, the status code, the place `site`, a description and
 * an explanation `longDescription`). A code it does not hold answers HTTP 404 with
 * `{"error":404,"message":"Not Found"}`.
 *
 * The page shows a scan's day alone, and "informazione non disponibile" for a scan without one.
 */
import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { spediamoRequestCode } from './number.js';
import { spediamoLabel, spediamoStage, statusMap } from './status.js';

export const PROVIDER = 'Spediamo';
// A shipment's reply is a few kilobytes.
export const SPEDIAMO_MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 300;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const STATUS = /^[A-Z][A-Z0-9_]{1,39}$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*(?:Just a moment|Attention Required|Access Denied)|captcha-delivery|awswaf/i;
// The couriers the page names by key whose catalog carrier tracks the waybill; SDA and Nexive are Poste
// Italiane's. GLS and TNT have a network for Italy's national shipments and others for the rest, and DHL's
// key does not say which of its networks carries the shipment.
const COURIERS: Readonly<Record<string, string>> = { SDA: 'poste-italiane', POST_IT: 'poste-italiane', NEXIVE: 'poste-italiane', BRT: 'brt', UPS: 'ups',
  FEDEX: 'fedex' };
const NATIONAL_COURIERS: Readonly<Record<string, string>> = { GLS: 'gls-it', TNT: 'tnt-it' };

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/**
 * The answer to a lookup the tracker refused: its own not-found reply is a code it does not hold;
 * anything else is an unavailable tracker.
 */
export function spediamoRefusal(status: number, body: string): Error {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    reply = null;
  }
  if (status === 404 && isRecord(reply) && reply.error === 404 && reply.message === 'Not Found') return new NotFoundError(PROVIDER);
  return new TransportError(PROVIDER, `${PROVIDER} tracker is unavailable`, { status });
}

/** A `{value}` day the reply gives, checked as a real date; null when it gives none. */
function day(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const match = isRecord(value) ? DAY.exec(text(value.value, 20)) : null;
  const date = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  if (!date) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid date`);
  return date;
}

// A shipment in these states no longer comes to its recipient.
const NOT_COMING = new Set(['COMING_BACK', 'CANCELLED']);

/** The day the shipment is expected, while it can still arrive on it; an estimate that is no day counts as none. */
function estimate(value: unknown, stage: Stage | undefined, state: string, latest: string): string | null {
  if (NOT_COMING.has(state) || stage === 'delivered' || stage === 'returned') return null;
  const match = isRecord(value) ? DAY.exec(text(value.value, 20)) : null;
  const date = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  return date && date >= latest.slice(0, 10) ? date : null;
}

/** A scan's time of day, as text or a `{value}`, when the reply gives one the page could show. */
function clock(value: unknown): string | null {
  const match = CLOCK.exec(text(isRecord(value) ? value.value : value, 20));
  return match ? `${match[1]}:${match[2]}:${match[3] ?? '00'}` : null;
}

/**
 * The courier the shipment is booked with and its waybill, when the catalog tracks that courier's waybills:
 * GLS and TNT for a shipment within Italy only.
 */
function handoff(reply: Record<string, unknown>): { carrier: string; number: string } | null {
  const courier = text(reply.courier, 40).toUpperCase();
  const carrier = COURIERS[courier] ?? (reply.type === 'DOMESTIC' ? NATIONAL_COURIERS[courier] : undefined);
  const number = normalizeTrackingNumber(text(reply.trackingNumber, 60));
  return carrier && /^[A-Z0-9]{4,40}$/.test(number) ? { carrier, number } : null;
}

/** The shipment the tracker holds under one code: its dated scans newest first, staged by their status codes. */
export function parseSpediamoReply(body: string, raw: string): CarrierResult {
  const code = spediamoRequestCode(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  if (text(reply.code, 40).toUpperCase() !== code) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);
  const scans = reply.tracking ?? [];
  if (!Array.isArray(scans) || scans.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
  const partner = handoff(reply);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
    const status = text(scan.status, 40);
    if (status && !STATUS.test(status)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan status`);
    // The page lists a scan without a day as one whose day it does not know.
    const date = day(scan.date);
    if (!date) continue;
    const time = clock(scan.time);
    const local = time ? `${date}T${time}` : date;
    // A scan without a description reads as its status's label, which the page shows beside it.
    const description = text(scan.description, 300) || (spediamoLabel(status) ?? status);
    if (!description) continue;
    const location = text(scan.site, 120);
    const key = JSON.stringify([local, status, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = status ? spediamoStage(status) : undefined;
    const worded = mapped ? { stage: mapped, source: 'carrier_map' } : classifyWording(description, 'in_transit');
    events.push({ local_time: local, description, ...(location ? { location } : {}), ...(status ? { provider_code: status } : {}),
      ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}),
      ...(status === 'COMING_BACK' ? { return_state: 'under_way' as const } : {}) });
  }
  if (!events.length) {
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed',
      ...(partner ? { deliveryCarrier: partner.carrier, deliveryTrackingNumber: partner.number } : {}) });
  }

  // Newest first, as the page lists them; the scans of one day keep the reply's order.
  events.sort((a, b) => (a.local_time!.slice(0, 10) < b.local_time!.slice(0, 10) ? 1 : a.local_time!.slice(0, 10) > b.local_time!.slice(0, 10) ? -1 : 0));
  const latest = events[0]!;
  // The shipment's own status is the page's headline; the newest staged scan stands in for a status it does not map.
  const state = text(reply.status, 40);
  const headline = spediamoStage(state);
  const lead = headline ? { stage: headline, stage_source: 'carrier_map' } : leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    ...(state === 'COMING_BACK' ? { return_state: 'under_way' as const } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: estimate(reply.expectedDeliveryDate, stage, state, latest.local_time!),
    ...(partner ? { delivery_carrier: partner.carrier, delivery_tracking_number: partner.number } : {}),
    events,
  };
}
