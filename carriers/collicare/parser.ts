/**
 * ColliCare's tracker. The tracking page at collicare.no asks `ttapiv1.collicare.com/…/public-search` for a
 * keyword, which answers the `orders` whose shipment number, package numbers or references match it, and
 * `partialResult` when a source system did not answer. An order carries its `details` (the shipment number
 * `freightBillNo`, its colli, weight and delivery window), its `packages` with their own steps, and its
 * shipment-level steps (`orderStatuses`), newest first: each a code (`status`, `unknown` for one the tracker
 * does not translate), its wording (`statusText`, English when translated, else Norwegian), its instant
 * (`dateAndTime`), the packages it covers and the proof of delivery.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { collicareCodeStage, statusMap } from './status.js';

export const PROVIDER = 'ColliCare';
// A shipment's reply is a few kilobytes for each package.
export const COLLICARE_MAX_BYTES = 1024 * 1024;
const MAX_EVENTS = 300;
// GS1 shipment numbers and SSCCs; the search takes any keyword, so 6 to 40 letters and digits with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-11-19T13:32:00.000Z", or a clock without an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/;

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : typeof value === 'number' ? String(value) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/[\s-]+/gu, '');

/** A ColliCare number, upper case and without spaces or dashes. */
export function normalizeCollicareNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** A step's clock: its instant when it states an offset, else its wall clock; undefined for a placeholder before 2000. */
function stepClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | undefined {
  const match = CLOCK.exec(text(value, 40));
  if (!match) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map((part) => Number(part ?? 0)) as [number, number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || minute > 59 || second > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
  }
  if (year < 2000) return undefined;
  if (match[7]) return { time: new Date(match[0]).toISOString() };
  return { local_time: `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}` };
}

/** Steps newest first, staged by their codes, else their English wording. */
function readSteps(steps: unknown): CarrierEvent[] {
  if (steps === undefined || steps === null) return [];
  if (!Array.isArray(steps) || steps.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of steps`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const step of steps as unknown[]) {
    if (!isRecord(step)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step`);
    const description = text(step.statusText, 300) || text(step.statusTextRaw, 300);
    if (!description) continue;
    const clock = stepClock(step.dateAndTime);
    if (!clock) continue;
    const raw = text(step.status, 40);
    const code = raw && raw !== 'unknown' ? raw : '';
    const key = JSON.stringify([clock, code, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    // The signature, photos and the step's coordinates are left out.
    const coded = code ? collicareCodeStage(code) : undefined;
    const worded = coded ? undefined : classifyWording(description, 'in_transit');
    events.push({ ...clock, description, ...(code ? { provider_code: code } : {}),
      ...(coded ? { stage: coded, stage_source: 'carrier_map' as const }
        : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  const key = (event: CarrierEvent) => event.time ?? event.local_time!;
  // The tracker lists steps newest first; steps at the same time keep its order.
  return events.sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0));
}

/** The order's delivery window, when it states one with both ends as instants. */
function deliveryWindow(details: Record<string, unknown>): Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from'> {
  const eta = details.eta;
  if (!isRecord(eta)) return { expected_delivery: null };
  const [from, to] = [eta.from, eta.to].map((value) => {
    const match = CLOCK.exec(text(value, 40));
    return match?.[7] && Number(match[1]) >= 2000 && Number.isFinite(Date.parse(match[0])) ? new Date(match[0]).toISOString() : undefined;
  });
  if (!to) return { expected_delivery: null };
  return { expected_delivery: to, ...(from && from < to ? { expected_delivery_from: from } : {}) };
}

/** The sender, and the recipient with the street, then the postcode and town. */
function parties(order: Record<string, unknown>): Pick<CarrierResult, 'sender_name' | 'receiver_name' | 'receiver_address'> {
  const sender = isRecord(order.from) ? text(order.from.name, 160) : '';
  const to = isRecord(order.to) ? order.to : {};
  const receiver = text(to.name, 160);
  const address = [text(to.street, 200), text(to.zipAndCity, 120)].filter(Boolean).join('\n');
  return { ...(sender ? { sender_name: sender } : {}), ...(receiver ? { receiver_name: receiver } : {}), ...(address ? { receiver_address: address } : {}) };
}

/** The proof of the delivery, which the page shows as a name, a note and a comment; `packageId` names the package asked, if one was. */
function proof(order: Record<string, unknown>, packageId: string): Pick<CarrierResult, 'signed_by' | 'delivery_note'> {
  const step = (Array.isArray(order.orderStatuses) ? order.orderStatuses as unknown[] : []).filter(isRecord).find((row) => row.status === 'delivered'
    && (text(row.podName, 160) || text(row.podDescr, 200) || text(row.podComment, 200))
    && (!packageId || (Array.isArray(row.packageIds) && row.packageIds.some((id) => squeeze(text(id, 64)) === packageId))));
  if (!step) return {};
  const name = text(step.podName, 160);
  const note = [...new Set([text(step.podDescr, 200), text(step.podComment, 200)])].filter(Boolean).join('; ');
  return { ...(/\p{L}/u.test(name) ? { signed_by: name } : {}), ...(note ? { delivery_note: note } : {}) };
}

/** A package's sides, in metres, when their product is the cubic metres stated beside them. */
function dimensionsOf(item: Record<string, unknown> | undefined): string | undefined {
  const sides = [item?.width, item?.height, item?.depth].map((side) => (typeof side === 'number' && side > 0 ? side : 0)) as [number, number, number];
  const volume = item?.m3;
  if (typeof volume !== 'number' || !(volume > 0) || Math.abs(sides[0] * sides[1] * sides[2] - volume) > Math.max(0.01, volume * 0.05)) return undefined;
  return `${sides.map((side) => Math.round(side * 1000) / 10).join(' × ')} cm`;
}

/** The reply for one number: the shipment or package it names, its steps newest first and its delivery window. */
export function parseCollicareReply(body: string, raw: string): CarrierResult {
  const number = normalizeCollicareNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || !Array.isArray(reply.orders)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  const orders = reply.orders as unknown[];
  if (!orders.every(isRecord)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid order`);
  if (!orders.length) {
    // A source system that did not answer may hold the number.
    if (reply.partialResult === true) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered without all of its systems`);
    throw new NotFoundError(PROVIDER);
  }

  // The search also matches references; only the order whose shipment number or package number is the whole number answers for it.
  let order: Record<string, unknown> | undefined;
  let pkg: Record<string, unknown> | undefined;
  for (const candidate of orders as Record<string, unknown>[]) {
    if (!isRecord(candidate.details)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an order without details`);
    if (candidate.packages !== undefined && !Array.isArray(candidate.packages)) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid packages`);
    const packages = (candidate.packages ?? []) as unknown[];
    if (squeeze(text(candidate.details.freightBillNo, 64)) === number) {
      order = candidate;
      break;
    }
    pkg = packages.find((item): item is Record<string, unknown> => isRecord(item) && squeeze(text(item.packageId, 64)) === number);
    if (pkg) {
      order = candidate;
      break;
    }
  }
  if (!order) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for other shipments`);
  const details = order.details as Record<string, unknown>;
  const packages = ((order.packages ?? []) as unknown[]).filter(isRecord);

  const events = readSteps(pkg ? pkg.packageStatuses : order.orderStatuses);
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const latest = events[0]!;

  // As the tracking page does, a shipment of several packages whose newest step is a delivery is on its way until
  // every package has been delivered.
  let partial: string | undefined;
  if (!pkg && latest.provider_code === 'delivered' && packages.length > 1) {
    const delivered = new Set<string>();
    for (const step of (Array.isArray(order.orderStatuses) ? order.orderStatuses : []) as unknown[]) {
      if (isRecord(step) && step.status === 'delivered' && Array.isArray(step.packageIds)) {
        for (const id of step.packageIds as unknown[]) delivered.add(text(id, 64));
      }
    }
    const count = packages.filter((item) => delivered.has(text(item.packageId, 64))).length;
    if (count < packages.length) partial = `${latest.description!} (${count}/${packages.length})`;
  }
  const lead = partial ? undefined : leadingScan(events, statusMap);
  const stage: Stage | undefined = partial ? 'in_transit' : (lead?.stage as Stage | undefined);
  const weight = typeof details.totalWeight === 'number' && Number.isFinite(details.totalWeight) && details.totalWeight > 0 ? details.totalWeight : undefined;
  const dimensions = dimensionsOf(pkg ?? (packages.length === 1 ? packages[0] : undefined));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: partial ?? latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(stage === 'delivered' ? { expected_delivery: null } : deliveryWindow(details)),
    ...(weight !== undefined && !pkg ? { weight_kg: weight } : {}),
    ...(dimensions ? { dimensions_text: dimensions } : {}),
    ...parties(order),
    ...(stage === 'delivered' ? proof(order, pkg ? number : '') : {}),
    events,
  };
}
