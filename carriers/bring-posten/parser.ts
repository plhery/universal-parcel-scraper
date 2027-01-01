import { DateTime } from 'luxon';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectByDay } from '../../core/result/pickup.js';
import { isDayAhead, windowEstimate } from '../../core/result/window.js';
import { calendarDay, countryTimeZone, explicitOffsetTime, isoTime } from '../../core/time/index.js';
import type { Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { clean, cleanScalar, textFromHtml } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { bringDescription, bringStatus, bringWording } from './status.js';
import { bringUnit, type BringUnit } from './units.js';

/**
 * A parcel or consignment number, or an S10, Norwegian or from abroad. The
 * tracker also takes a parcel's SSCC with its 00 application identifier and
 * answers for the 18-digit parcel number, which is what gets asked.
 */
export function normalizeBringNumber(raw: string): string {
  const typed = normalizeTrackingNumber(raw);
  const number = /^00\d{18}$/.test(typed) ? typed.slice(2) : typed;
  if (!/^\d{17,18}$/.test(number) && !(/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(number) && isValidS10TrackingNumber(number))) {
    throw new InvalidInputError('Bring', 'Bring requires a parcel or consignment tracking number');
  }
  return number;
}

type Clock = Pick<CarrierEvent, 'time' | 'local_time' | 'time_zone' | 'time_zone_basis'> & { provider_time_text?: string };

function clock(value: unknown): Clock {
  if (value != null && typeof value !== 'string') throw new SchemaError('Bring', 'Invalid event clock');
  const raw = clean(value, 64);
  const base = '^\\d{4}-\\d{2}-\\d{2}T(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d{1,9})?';
  if (new RegExp(`${base}(?:Z|[+-](?:0\\d|1[0-3]):?[0-5]\\d|[+-]14:?00)$`).test(raw)) {
    const time = explicitOffsetTime(raw);
    if (time) return { time: time.iso };
  }
  if (new RegExp(`${base}$`).test(raw)) {
    const wall = DateTime.fromISO(raw, { zone: 'UTC' });
    if (wall.isValid) return { local_time: wall.toISO({ includeOffset: false }) };
  }
  return raw ? { provider_time_text: raw } : {};
}

/**
 * The sending post's events on an item from abroad, before its arrival in Norway (D): the posting (A), the arrival at
 * and despatch from the outward office of exchange (B, C) and export customs (M). Bring gives that post's wall clock
 * with Oslo's offset: Chinese, Singaporean and Ukrainian items show the hour their post states on its own clock, with
 * +01:00 for its +08:00 or +02:00. Read on the sending country's clock, or kept as a wall clock when it has several.
 */
const SENDING_POST_EVENTS = new Set(['A', 'B', 'C', 'M']);
function sendingPostClock(value: unknown, zone: string | null): Clock | null {
  const wall = typeof value === 'string'
    ? /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})$/.exec(value.trim())?.[1] : undefined;
  if (!wall || !DateTime.fromISO(wall, { zone: 'UTC' }).isValid) return null;
  const time = zone ? isoTime(wall, zone)?.iso : undefined;
  return time ? { time, local_time: wall, time_zone: zone!, time_zone_basis: 'place' } : { local_time: wall };
}

/** Change and notification notices can sit above the scan the portal summarizes. */
const NOTICES = new Set(['DELIVERY_CHANGED', 'NOTIFICATION_SENT']);
const SUMMARY_KEYS = ['status', 'dateIso', 'lmEventCode', 'city'];

/**
 * Whether the one piece of a consignment that counts no items goes by its sender's own reference in place of its number, as
 * a parcel returned from Norway under a Norwegian S10 does: the page then says the number only as the one it is for.
 */
function namedByReference(payload: Record<string, unknown>, consignment: Record<string, unknown>, piece: Record<string, unknown>, number: string): boolean {
  return /^[A-Z]{2}\d{9}NO$/.test(number) && payload.trackingNumber === number
    && typeof piece.packageNumber === 'string' && piece.packageNumber !== '' && piece.packageNumber === consignment.senderReference;
}

/**
 * The one piece the number names: the single piece of a consignment, or the
 * piece whose own number was asked within a larger one. A consignment number
 * names no piece of a larger consignment.
 */
function selectParcel(payload: Record<string, unknown>, consignment: Record<string, unknown>, pieces: unknown[], number: string): unknown {
  if (!isRecord(consignment.domain) || typeof consignment.domain.isMultiParcel !== 'boolean') {
    throw new IndeterminateError('Bring', 'No complete single-piece consignment');
  }
  if (consignment.numberOfConsignmentItems === 1 && pieces.length === 1 && !consignment.domain.isMultiParcel) return pieces[0];
  // Mail from abroad is its own consignment: the reply counts no items and names the piece by the number asked, under
  // that number or, on Posten's page for a parcel from Singapore, a short id of Posten's own.
  if (consignment.numberOfConsignmentItems === 0 && pieces.length === 1 && !consignment.domain.isMultiParcel
    && isRecord(pieces[0]) && (pieces[0].packageNumber === number || namedByReference(payload, consignment, pieces[0], number))) return pieces[0];
  const named = pieces.filter(piece => isRecord(piece) && piece.packageNumber === number);
  // The count is the sender's announcement: a consignment of three can list four pieces, each under its own number.
  if (consignment.consignmentId === number || named.length !== 1 || pieces.length < 2) throw new IndeterminateError('Bring', 'No complete single-piece consignment');
  return named[0];
}

function text(value: unknown, max: number): string { return typeof value === 'string' ? clean(value, max) : ''; }

/** A scan's sentence without the link it can hold. */
function sentenceOf(row: unknown): string {
  return isRecord(row) ? textFromHtml(row.description, 500).replace(/\s+([.,;:!?])/g, '$1') : '';
}

/**
 * The consignment's number, with its pieces when the reply lists as many as the sender announced. Mail from abroad
 * counts no items: it is the consignment itself.
 */
function shipmentOf(consignment: Record<string, unknown>, pieces: unknown[]): Pick<CarrierResult, 'shipment_number' | 'piece_numbers'> {
  const announced = consignment.numberOfConsignmentItems;
  if (typeof announced !== 'number' || announced < 1) return {};
  return { shipment_number: text(consignment.consignmentId, 64),
    ...(pieces.length >= announced ? { piece_numbers: pieces.map(piece => isRecord(piece) ? text(piece.packageNumber, 64) : '') } : {}) };
}

/** The recipient's street, then their postcode and town. */
function recipientAddress(value: unknown): string {
  if (!isRecord(value)) return '';
  return [text(value.addressLine1, 200), [text(value.postalCode, 12), text(value.city, 80)].filter(Boolean).join(' ')].filter(Boolean).join('\n');
}

/** The day the portal estimates, once it says the estimate is available, with the hours it gives for it. */
function estimatedDay(domain: Record<string, unknown>): string | null {
  const eta = domain.eta;
  if (!isRecord(eta) || eta.status !== 'AVAILABLE' || typeof eta.dateOfEstimatedDeliveryIso !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(eta.dateOfEstimatedDeliveryIso);
  const day = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  const span = eta.estimatedTimeSpanOfDelivery;
  if (!day || !isRecord(span)) return day;
  const [from, to] = [text(span.startTime, 5), text(span.endTime, 5)];
  return from && to ? windowEstimate(`${day} ${from}`, `${day} ${to}`).expected_delivery ?? day : day;
}

/**
 * Whether the parcel was collected at the pickup point the portal names: the
 * delivery, and the movement before it that made the parcel ready for pickup,
 * were scanned at that point's unit. Notices prove no movement.
 */
function collectedAt(rows: Record<string, unknown>[], pickupUnit: unknown): boolean {
  const unit = cleanScalar(pickupUnit, 32);
  const moves = rows.filter(row => bringStatus(String(row.status), text(row.lmCauseCode, 8)));
  const index = moves.findIndex(row => row.status !== 'DELIVERED');
  return Boolean(unit) && index > 0 && moves[index]!.status === 'READY_FOR_PICKUP'
    && moves.slice(0, index + 1).every(row => cleanScalar(row.unitId, 32) === unit);
}

/** The unit the reply names as the parcel's pickup point, for a payload `parseBring` has read. */
export function pickupUnit(payload: unknown, rawNumber: string): BringUnit | null {
  const consignment = isRecord(payload) ? payload.consignmentWithDomainAsync : null;
  if (!isRecord(consignment) || !Array.isArray(consignment.packageSet)) return null;
  const parcel = selectParcel(payload as Record<string, unknown>, consignment, consignment.packageSet, normalizeBringNumber(rawNumber));
  return isRecord(parcel) ? bringUnit(parcel) : null;
}

export function parseBring(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizeBringNumber(rawNumber);
  if (!isRecord(payload)) throw new SchemaError('Bring');
  if (payload.error != null || payload.errorState != null) throw new IndeterminateError('Bring', 'Consumer tracking returned no bound history');
  const consignment = payload.consignmentWithDomainAsync;
  if (!isRecord(consignment) || !Array.isArray(consignment.packageSet)) throw new SchemaError('Bring');
  if (!consignment.packageSet.length) throw new IndeterminateError('Bring', 'No complete single-piece consignment');
  const parcel = selectParcel(payload, consignment, consignment.packageSet, number);
  if (!isRecord(parcel) || typeof parcel.brand !== 'string'
    || typeof consignment.consignmentId !== 'string' || typeof parcel.packageNumber !== 'string'
    || (consignment.consignmentId !== number && parcel.packageNumber !== number && !namedByReference(payload, consignment, parcel, number))) throw new SchemaError('Bring', 'Different consignment or parcel');
  // Mail from abroad that Posten has not handled yet: the page names the item by its own number under no brand,
  // with the sending post's scans. Posten lists the item without a scan of its own yet; the reply has not changed.
  if (parcel.brand === 'UNDEFINED' && /^[A-Z]{2}\d{9}[A-Z]{2}$/.test(number) && parcel.packageNumber === number) {
    throw new NoHistoryError('Bring', 'Posten has not handled this item from abroad yet', { reason: 'listed' });
  }
  if (!['POSTEN', 'BRING'].includes(parcel.brand)) throw new SchemaError('Bring', 'Unknown brand');
  if (!isRecord(parcel.domain) || !isRecord(parcel.domain.latestSignificantEvent)
    || !Array.isArray(parcel.eventSet) || parcel.eventSet.length > 500) throw new SchemaError('Bring');
  const summary = parcel.domain.latestSignificantEvent;
  const significant = parcel.eventSet.filter((row): row is Record<string, unknown> => isRecord(row) && row.insignificant === false);
  const selected = [significant[0], significant.find(row => !NOTICES.has(String(row.status)))];
  if (summary.insignificant !== false
    || !selected.some(row => row && SUMMARY_KEYS.every(key => summary[key] === row[key]))) {
    throw new IndeterminateError('Bring', 'Latest significant scan does not match the public summary');
  }
  // The website's simplified EN_ROUTE also covers dispatches and exceptions.
  // A terminal summary must still agree with the exact terminal event code.
  const simple = parcel.domain.currentStatus;
  const terminal = summary.status === 'DELIVERED' ? 'DELIVERED' : summary.status === 'DELIVERED_SENDER' ? 'DELIVERED_RETURN' : null;
  if (typeof simple !== 'string' || (terminal && simple !== terminal)
    || (!terminal && ['DELIVERED', 'DELIVERED_RETURN'].includes(simple))) throw new IndeterminateError('Bring', 'Inconsistent terminal summary');
  const events: CarrierEvent[] = [];
  const labels = new Map<CarrierEvent, string>();
  // On an item from abroad, the rows below the oldest arrival in Norway, newest first, are the sending post's.
  const abroad = /^[A-Z]{2}\d{9}[A-Z]{2}$/.test(number) && !number.endsWith('NO');
  const sendingZone = abroad ? countryTimeZone(number.slice(-2)) : null;
  const arrival = (parcel.eventSet as unknown[]).reduce<number>((at, row, index) => (isRecord(row) && row.lmEventCode === 'D' ? index : at), -1);
  const rowClock = (row: Record<string, unknown>, index: number): Clock => (abroad && index > arrival
    && SENDING_POST_EVENTS.has(String(row.lmEventCode)) ? sendingPostClock(row.dateIso, sendingZone) : null) ?? clock(row.dateIso);
  for (const [index, row] of parcel.eventSet.entries()) {
    if (!isRecord(row) || typeof row.status !== 'string' || !/^[A-Z0-9_]{1,64}$/.test(row.status)
      || typeof row.insignificant !== 'boolean' || (row.city != null && typeof row.city !== 'string')) throw new SchemaError('Bring', 'Invalid parcel scan');
    const cause = text(row.lmCauseCode, 8);
    const mapped = bringStatus(row.status, cause, sentenceOf(row));
    const event: CarrierEvent = { ...rowClock(row, index), provider_code: row.status, description: bringDescription(row.status, cause, sentenceOf(row)),
      location: clean(row.city, 200), ...(mapped ? { stage: mapped.stage } : {}) };
    events.push(event);
    labels.set(event, bringWording(row.status, cause));
  }
  const currentCause = text(summary.lmCauseCode, 8);
  const said = bringStatus(String(summary.status), currentCause, sentenceOf(summary));
  const currentRow = parcel.eventSet.findIndex(row => isRecord(row) && SUMMARY_KEYS.every(key => summary[key] === row[key]));
  const currentClock = rowClock(summary, currentRow);
  let returning = false;
  for (const event of [...events].reverse()) {
    if (event.provider_code === 'RETURN' || event.provider_code === 'DELIVERED_SENDER') returning = true;
    // A delivery to the recipient ends a return that was called off: its sender's has its own status.
    else if (event.provider_code === 'DELIVERED') returning = false;
    if (returning) Object.assign(event, { provider_leg: 'return', ...(event.stage ? { stage: returnLegStage(event.stage as Stage) } : {}) });
  }
  // On the way back the summary's scan is part of the return too.
  const current = said && events[currentRow]?.provider_leg === 'return'
    ? { status: 'exception' as const, stage: returnLegStage(said.stage) } : said;
  const seen = new Set<string>();
  const unique = events.filter(event => { const key = JSON.stringify({ ...event, description: labels.get(event) }); if (seen.has(key)) return false; seen.add(key); return true; });
  const weight = parcel.weightInKgs;
  const dimensions = [parcel.lengthInCm, parcel.widthInCm, parcel.heightInCm];
  // The portal names the sender, usually the shop; registered letters carry none.
  const sender = text(consignment.senderName, 200) || text(parcel.senderName, 200);
  const pickupInfo = isRecord(parcel.domain.deliveryType) && isRecord(parcel.domain.deliveryType.pickupPointInfo)
    ? parcel.domain.deliveryType.pickupPointInfo : {};
  const atPickupPoint = current?.stage === 'ready_for_pickup'
    || (current?.stage === 'delivered' && collectedAt(parcel.eventSet.filter(isRecord), parcel.expectedPickupUnitId));
  const pickup = atPickupPoint ? text(parcel.expectedPickupUnitName, 200) || text(pickupInfo.expectedPickupUnitName, 200) : '';
  const country = isRecord(consignment.recipientAddress) ? consignment.recipientAddress.countryCode : undefined;
  const recipient = text(parcel.recipientName, 160);
  const address = recipientAddress(consignment.recipientAddress);
  const service = text(parcel.productName, 80);
  // A deviation, such as a delay or a parcel sent to another town first, leaves the day the portal still names ahead of it.
  const estimate = estimatedDay(parcel.domain);
  const deviates = summary.status === 'DEVIATION' && current?.stage !== 'accepted';
  const deviated = deviates && simple === 'EN_ROUTE'
    && events[currentRow]?.provider_leg !== 'return' && estimate !== null && isDayAhead(estimate, events, event => event.time ?? event.local_time);
  const active = current && !deviates && ['pending', 'in_transit', 'out_for_delivery'].includes(current.status) && current.stage !== 'ready_for_pickup';
  return { status: current?.status ?? 'unknown', ...(current ? { current_stage: current.stage } : {}),
    last_status_text: bringDescription(String(summary.status), currentCause, sentenceOf(parcel.eventSet[currentRow])), last_update: currentClock.time ?? null,
    last_update_local: currentClock.local_time ?? null, expected_delivery: active || deviated ? estimate : null,
    ...(current?.status === 'delivered' && currentClock.time ? { delivered_at: currentClock.time } : {}),
    ...(sender ? { sender_name: sender } : {}), ...(recipient ? { receiver_name: recipient } : {}),
    ...(address ? { receiver_address: address } : {}), ...(pickup ? { pickup_point: pickup } : {}),
    ...collectByDay(current?.stage, parcel.dateOfReturnIso), ...(service ? { service_name: service } : {}),
    ...(typeof country === 'string' && /^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...(normalizeTrackingNumber(rawNumber) !== number ? { canonical_tracking_number: number } : {}),
    ...shipmentOf(consignment, consignment.packageSet),
    ...(typeof weight === 'number' && Number.isFinite(weight) && weight > 0 && weight <= 100_000 ? { weight_kg: weight } : {}),
    ...(dimensions.every(value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100_000)
      ? { dimensions_text: `${dimensions.join(' × ')} cm` } : {}), events: unique.slice(0, 100) };
}
