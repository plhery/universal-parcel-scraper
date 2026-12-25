import { DateTime } from 'luxon';
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { windowEstimate } from '../../core/result/window.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { AT_COUNTER, classifyPurolatorStatus } from './status.js';

export function normalizePurolatorNumber(raw: string): string {
  const number = raw.toUpperCase().replace(/[\s.-]/g, '');
  if (!/^(?:[0-6]\d{11}|(?!BYS)[A-Z]{3}\d{9})$/.test(number)) throw new InvalidInputError('Purolator', 'Purolator requires a Purolator tracking PIN');
  return number;
}

/**
 * The day Purolator expects to deliver on, with the time or the evening's hours its page prints after it: "2026-01-03",
 * "2026-01-03 12:00:00", "2026-01-03 17:00 - 21:00". It is kept while the parcel is still on its way and dropped once it
 * is earlier than the newest scan's day, or the parcel is delivered, returned or waiting at a counter.
 */
function estimate(value: unknown, stage: string | undefined, latest: CarrierEvent): string | null {
  const [, day, from, to] = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2})(?::\d{2}| - (\d{2}:\d{2}))?)?$/.exec(clean(value, 32)) ?? [];
  if (!day || (stage && ['delivered', 'returned', 'ready_for_pickup'].includes(stage))) return null;
  const clock = latest.local_time ?? latest.time;
  const latestDay = typeof clock === 'string' ? clock.slice(0, 10) : '';
  if (latestDay && day < latestDay) return null;
  const timed = from && from !== '00:00';
  return windowEstimate(timed ? `${day} ${from}` : day, timed ? `${day} ${to ?? from}` : day).expected_delivery ?? null;
}

// A signer, name or address as text: a string with a letter in it, never a link to a picture.
function detail(value: unknown, max: number): string {
  const text = clean(value, max);
  return /\p{L}/u.test(text) && !/^(?:https?:|data:)/i.test(text) && !/^n\/?a$/i.test(text) ? text : '';
}

/** Canada Post's number for a parcel Purolator hands to it, where the page links it: beside a scan whose reason is "CPC". */
function canadaPostNumber(item: Record<string, unknown>, rows: readonly unknown[]): string {
  const number = isRecord(item.lastEvent) ? cleanScalar(item.lastEvent.partnerPin, 40).toUpperCase() : '';
  return /^(?:\d{16}|[A-Z]{2}\d{9}CA)$/.test(number) && rows.some(row => isRecord(row) && /^CPC\b/.test(clean(row.reasonCode, 40))) ? number : '';
}

/** The shipment's number, its first package's, and every package's, where the reply lists all of several. */
function shipmentNumbers(shipment: Record<string, unknown>, packages: readonly Record<string, unknown>[]): Pick<CarrierResult, 'shipment_number' | 'piece_numbers'> {
  const [number = '', ...pieces] = [shipment.shipmentPin, ...packages.map(entry => entry.pin)].map(pin => cleanScalar(pin, 40).toUpperCase());
  return number && pieces.length > 1 && shipment.pieceTotalCount === pieces.length && pieces.every(Boolean) ? { shipment_number: number, piece_numbers: pieces } : {};
}

/** A scan's town, province and country. The scans Purolator's own systems write, as for a label, name the carrier as their town. */
function scanPlace(value: unknown): string {
  if (!isRecord(value)) return '';
  const city = clean(value.city, 100);
  return [/^purolator$/i.test(city) ? '' : city, clean(value.provinceState, 32), clean(value.countryCode, 2)].filter(Boolean).join(', ');
}

export function parsePurolator(payload: unknown, number: string): CarrierResult {
  const requested = normalizePurolatorNumber(number);
  if (!isRecord(payload) || !Array.isArray(payload.searchResult) || payload.searchResult.length !== 1 || !isRecord(payload.searchResult[0])
    || !Array.isArray(payload.shipment) || payload.shipment.length > 100) throw new SchemaError('Purolator');
  const search = payload.searchResult[0];
  if (search.trackingId !== requested || search.sequenceId !== 1) throw new SchemaError('Purolator', 'Purolator returned a different search');
  // CONFLICT also occurs for an unknown-looking PIN. It is never a clean negative.
  // NOT FOUND covers numbers Purolator never issued and PINs whose history it no
  // longer keeps. The reason marks it as an answer about the number, not an outage.
  if (search.status !== 'FOUND') throw new IndeterminateError('Purolator', 'Purolator did not return a unique matching shipment',
    search.status === 'NOT FOUND' && search.shipmentIndex === -1 && !payload.shipment.length ? { reason: 'portal_not_found' } : {});
  if (search.type !== 'PIN' || !Number.isInteger(search.shipmentIndex) || !Number.isInteger(search.packageIndex)
    || (search.shipmentIndex as number) < 0 || (search.packageIndex as number) < 0) throw new SchemaError('Purolator');
  const shipment: unknown = payload.shipment[search.shipmentIndex as number];
  if (!isRecord(shipment) || !Array.isArray(shipment.package) || shipment.package.length > 100 || !shipment.package.every(isRecord)) throw new SchemaError('Purolator');
  const item = shipment.package[search.packageIndex as number];
  if (!item || item.pin !== requested || shipment.package.filter((candidate) => candidate.pin === requested).length !== 1) {
    throw new SchemaError('Purolator', 'Purolator did not return one matching package');
  }
  if (!Array.isArray(item.events) || item.events.length > 500) throw new SchemaError('Purolator');
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const raw of item.events) {
    if (!isRecord(raw)) throw new SchemaError('Purolator', 'Purolator returned an incomplete scan row');
    const description = clean(raw.description, 500);
    const code = clean(raw.code, 64);
    if (!description || !code) throw new SchemaError('Purolator', 'Purolator returned a scan without wording or code');
    const rawTime = clean(raw.dateTime, 64);
    const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/.test(rawTime)
      ? explicitOffsetTime(rawTime) : null;
    // The cross-country endpoint sends local wall clocks with no zone. UTC
    // validates the digits only; it is not assigned to the event.
    const wall = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(rawTime)
      ? DateTime.fromFormat(rawTime, 'yyyy-MM-dd HH:mm:ss', { zone: 'UTC' }) : null;
    const local = wall?.isValid ? wall.toISO({ includeOffset: false, suppressMilliseconds: true }) : null;
    const location = scanPlace(raw.location);
    const key = `${instant?.iso ?? local ?? rawTime}\u0000${code}\u0000${description}\u0000${location}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = classifyPurolatorStatus(code);
    events.push({ description, provider_code: code, ...(location ? { location } : {}),
      ...(instant ? { time: instant.iso } : local ? { local_time: local } : rawTime ? { provider_time_text: rawTime } : {}),
      ...(mapped ? { stage: mapped.stage } : {}) });
  }
  if (!events.length) throw new IndeterminateError('Purolator', 'Purolator returned no tracking scans');
  // The delivery's code also records the hand-over to the counter that then holds the parcel, minutes before its pickup opens.
  for (const [index, event] of events.entries()) {
    if (event.provider_code === '9000' && events[index - 1]?.provider_code === '9550') {
      events[index] = { ...event, description: AT_COUNTER, original_description: event.description!, stage: 'ready_for_pickup' };
    }
  }
  // Request eventSortOrder=d and preserve that order, including unresolved clocks.
  const latest = events[0]!;
  const mapped = classifyPurolatorStatus(latest.provider_code ?? '');
  // Shipment weight describes the entire shipment; do not attach it to one
  // piece of a multi-package shipment.
  const measured = shipment.pieceTotalCount === 1 && shipment.package.length === 1 && isRecord(shipment.details) && isRecord(shipment.details.weight)
    ? shipment.details.weight : null;
  const weight = measured && typeof measured.value === 'number' && Number.isFinite(measured.value) && measured.value > 0 ? measured.value : null;
  const unit = measured ? clean(measured.unit, 8).toUpperCase() : '';
  const weightKg = weight !== null ? unit === 'LB' ? weight * 0.45359237 : unit === 'KG' ? weight : null : null;
  const details = isRecord(shipment.details) ? shipment.details : {};
  const destination = clean(details.receiverCountryCode, 8);
  const receiver = detail(details.receiverName, 120);
  const address = [detail(details.receiverAddress, 240), detail(details.postalCode, 16)].filter(Boolean).join(', ');
  const delivery = isRecord(item.details) && isRecord(item.details.deliveryDetails) ? item.details.deliveryDetails : {};
  const signer = mapped?.status === 'delivered' ? detail(delivery.signature, 120) : '';
  const expected = estimate(item.estimatedDeliveryDate, mapped?.stage, latest);
  const partner = canadaPostNumber(item, item.events);
  return { status: mapped?.status ?? 'unknown', ...(mapped ? { current_stage: mapped.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null, last_update_local: latest.local_time ?? null,
    expected_delivery: expected,
    // Without a day the page prints a number of business days, from no day it states.
    ...(expected || ['delivered', 'returned', 'ready_for_pickup'].includes(mapped?.stage ?? '') ? {} : unreadEstimates({ 'package.transitDays': item.transitDays })),
    ...shipmentNumbers(shipment, shipment.package),
    ...(partner ? { delivery_carrier: 'canada-post', delivery_tracking_number: partner } : {}),
    ...(mapped?.status === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(/^[A-Z]{2}$/.test(destination) ? { destination_country: destination } : {}),
    ...(receiver ? { receiver_name: receiver } : {}), ...(address ? { receiver_address: address } : {}),
    ...(signer ? { signed_by: signer } : {}),
    ...(weightKg !== null ? { weight_kg: weightKg } : {}), events: events.slice(0, 100) };
}
