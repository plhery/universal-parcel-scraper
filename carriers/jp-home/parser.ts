import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InputRequiredError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { isDayAhead, isEmptyDate, windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { isCancelled, isCompliant, isDelivery, isIssue, isNoticeLeft, jpHomeStage } from './status.js';

export const PROVIDER = 'jp-home';
export const JP_HOME_MAX_BYTES = 1024 * 1024;

// France, Belgium and Luxembourg keep one clock, so a time without an offset is an instant all the same.
const ZONE = 'Europe/Paris';
const NUMBER = /^[A-Z0-9]{4,40}$/;
const POSTCODE = /^(?=.*\d)[A-Z0-9]{3,12}$/;
const MAX_EVENTS = 500;
// The shortest end two references share that still says they are one order.
const SHARED_END = 8;
const SETTLED: ReadonlySet<Stage> = new Set(['delivered', 'exception', 'returned']);

/** The order number as the shop's or JP HOME's message gives it. */
export function normalizeJpHomeNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'JP HOME requires an order number of letters and digits');
  return number;
}

/** The delivery postcode, which every lookup needs, without the country's letters before it. */
export function normalizeJpHomePostcode(raw: string | null | undefined): string {
  const postcode = (raw ?? '').toUpperCase().replace(/[\s-]+/g, '').replace(/^(?:FR?|BE?|LU?)(?=\d{4,5}$)/, '');
  if (!postcode) throw new InputRequiredError(PROVIDER, 'postcode', 'JP HOME shows an order only with its delivery postcode');
  if (!POSTCODE.test(postcode)) throw new InvalidInputError(PROVIDER, 'JP HOME requires the delivery postcode');
  return postcode;
}

const field = (row: JsonObject, key: string, max: number): string => (typeof row[key] === 'string' ? clean(row[key], max) : '');

/**
 * Whether the order the service found is the one asked: its own reference or the additional one. A shop's order
 * number can stand behind the shop's name in one of them (`IKEA` and nine digits), so one may end with the other.
 */
function isAsked(tracking: JsonObject, number: string): boolean {
  return [tracking.reference, tracking.reference2].some((value) => {
    if (typeof value !== 'string' && typeof value !== 'number') return false;
    const reference = normalizeTrackingNumber(String(value));
    const [short, long] = reference.length < number.length ? [reference, number] : [number, reference];
    return short === long || (short.length >= SHARED_END && long.endsWith(short));
  });
}

/** The order in the service's reply to a number and postcode it matched. */
export function readJpHomeOrder(body: string, status: number, number: string): JsonObject {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, 'JP HOME answered with something other than JSON');
  }
  if (!isRecord(reply) || typeof reply.success !== 'boolean') throw new SchemaError(PROVIDER, 'JP HOME answered without its lookup result');
  if (!reply.success) {
    // An unknown number and another postcode get the same answer, so it does not show the order is missing.
    if (reply.code === 'not_found') {
      throw new IndeterminateError(PROVIDER, 'JP HOME shows nothing for that order number and postcode', { reason: 'portal_not_found' });
    }
    if (status === 400) throw new InvalidInputError(PROVIDER, 'JP HOME does not take that postcode');
    throw new SchemaError(PROVIDER, 'JP HOME refused the lookup without a reason it is known to give');
  }
  if (!isRecord(reply.tracking)) throw new SchemaError(PROVIDER, 'JP HOME answered without the order');
  if (!isAsked(reply.tracking, number)) throw new IndeterminateError(PROVIDER, 'JP HOME answered for another order');
  return reply.tracking;
}

interface Scan { event: CarrierEvent; code: string; at: number; index: number }

/** The order's scans, newest first. The page leaves out one without a label or code; one without a date has no place here. */
function scansOf(tracking: JsonObject, delivered: boolean, collected: boolean): Scan[] {
  const rows = tracking.events ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, 'JP HOME answered without the order’s events');
  const scans: Scan[] = [];
  rows.forEach((row, index) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'JP HOME answered an event that is none');
    const code = field(row, 'code', 40).toUpperCase();
    // The page drops the question its appointment label ends with.
    const label = field(row, 'label', 300).replace(/\s*(?:Voulez-vous la modifier\s*\?|Would you like to change it\s*\?)$/iu, '');
    if ((!label && !code) || row.date === null || row.date === '' || row.date === undefined || isEmptyDate(row.date)) return;
    const time = isoTime(row.date, ZONE);
    if (!time) throw new SchemaError(PROVIDER, 'JP HOME answered an event without a readable date');
    const read = jpHomeStage(code);
    // At a collection the lorry comes for the goods, not with them.
    const stage = collected && read === 'out_for_delivery' ? undefined : read;
    scans.push({ code, at: time.timestamp, index, event: { time: time.iso, description: label || code,
      ...(code ? { provider_code: code } : {}), ...(stage ? { stage, stage_source: 'carrier_map' } : {}) } });
  });
  scans.sort((a, b) => b.at - a.at || a.index - b.index);
  // An order is delivered once, so an older scan of the family, as of a planned delivery, stays without a stage.
  const handed = delivered ? scans.find(({ code }) => isDelivery(code)) : undefined;
  if (handed) Object.assign(handed.event, { stage: 'delivered', stage_source: 'carrier_map' });
  return scans;
}

/** The order's stage, in the order the page tests for it: cancelled, an issue, a notice left, then the order's own status and steps. */
function stageOf(tracking: JsonObject, latest: string, collected: boolean): Stage {
  const issue = typeof tracking.issueType === 'string' ? tracking.issueType : '';
  if (issue ? issue === 'cancelled' : tracking.cancelled === true || isCancelled(latest)) return 'exception';
  if (!isCompliant(latest) && (issue === 'status_anomaly' || tracking.statusAnomaly === true)) return 'exception';
  if (issue ? issue === 'generic_anomaly' : tracking.genericEventAnomaly === true || isIssue(latest)) return 'exception';
  if (isNoticeLeft(latest) && (!issue || issue === 'notice_left')) return 'failed_attempt';
  const status = Number(tracking.status ?? 0);
  if (status === 1) return collected ? 'accepted' : 'delivered';
  if (status === 2 || status === 3) return 'exception';
  if (tracking.delivering === true && !collected) return 'out_for_delivery';
  return tracking.received === true ? 'in_transit' : 'registered';
}

/** A planned moment on the recipient's clock: its day alone when it names midnight. */
function planned(...values: unknown[]): string | null {
  const value = values.find((candidate) => typeof candidate === 'string' && candidate && !isEmptyDate(candidate));
  const time = value === undefined ? null : isoTime(value, ZONE);
  return time ? DateTime.fromISO(time.iso).setZone(ZONE).toFormat("yyyy-MM-dd'T'HH:mm").replace('T00:00', '') : null;
}

function estimateOf(tracking: JsonObject, scans: readonly CarrierEvent[]): WindowEstimate {
  const start = planned(tracking.rdvStart, tracking.tHeureDebutRDV, tracking.THeureDebutRDV);
  const day = start ?? planned(tracking.deliveryDate);
  const end = start ? planned(tracking.rdvEnd, tracking.tHeureFinRDV, tracking.THeureFinRDV) : null;
  if (!day || !isDayAhead(day, scans, ({ time }) => time && DateTime.fromISO(time).setZone(ZONE).toISODate())) return { expected_delivery: null };
  return windowEstimate(day, end ?? day);
}

/** The order's stage, scans and appointment, the shop it comes from and whom it goes to. */
export function parseJpHome(tracking: JsonObject): CarrierResult {
  const collected = tracking.isPickup === true;
  const scans = scansOf(tracking, Number(tracking.status ?? 0) === 1 && !collected, collected);
  const events = scans.map(({ event }) => event);
  const stage = stageOf(tracking, scans[0]?.code ?? '', collected);
  const delivery = stage === 'delivered' ? events.find((event) => event.stage === 'delivered')?.time : undefined;
  const sender = field(tracking, 'clientName', 120);
  const receiver = [field(tracking, 'firstName', 80), field(tracking, 'lastName', 80)].filter(Boolean).join(' ');
  const service = field(tracking, 'prestationLabel', 120) || field(tracking, 'prestation', 120);
  return {
    status: languageStageStatus(stage),
    current_stage: stage,
    current_stage_source: 'carrier_map',
    last_status_text: events[0]?.description ?? null,
    last_update: events[0]?.time ?? null,
    ...(SETTLED.has(stage) ? { expected_delivery: null } : estimateOf(tracking, events)),
    ...(delivery ? { delivered_at: delivery } : {}),
    ...(sender ? { sender_name: sender } : {}),
    ...(/\p{L}/u.test(receiver) ? { receiver_name: receiver } : {}),
    ...(service ? { service_name: service } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
