/**
 * BFT Logistik's tracker. The app at t.bftlogistik.dk reads a shipment from
 * `tntapi.bftlogistik.dk/api/v1/orders/anonymous/<shipment id>`, which answers the shipment as JSON: its id
 * (`shipmentId`), its status (`deliveryStatus`, 1 to 6), the sender, the recipient and the packages, each
 * with its scans (`statuses`: `dateTime`, `comments`, and photos, signatures and coordinates). A shipment
 * id it does not hold gets HTTP 404 and the text "Order not found", which the page words "Der findes ikke
 * noget på det søgte shipmentnummer".
 *
 * The page reads a scan's time with `new Date()` and shows it on the reader's clock, so a time without an
 * offset is the wall clock the tracker wrote.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean, cleanScalar } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { bftDeliveryStage, statusMap } from './status.js';

export const PROVIDER = 'BFT Logistik';
export const BFT_MAX_BYTES = 512 * 1024;
const MAX_PACKAGES = 200;
const MAX_EVENTS = 300;
// BFT publishes no layout for its shipment ids: 4 to 64 letters, digits and hyphens.
const NUMBER = /^[A-Za-z0-9][A-Za-z0-9-]{3,63}$/;
// "2026-03-14T10:32:05", with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

const text = (value: unknown, max: number) => clean(value, max);

/** A BFT shipment id without spaces, its case kept as the tracking link carries it. */
export function normalizeBftNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 80 ? raw.replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} shipment ids are 4 to 64 letters, digits and hyphens`);
  return number;
}

/** The tracker's answer for a shipment id it does not hold, with HTTP 404. */
export const isBftNotFound = (body: string): boolean => body.trim() === 'Order not found';

/** A scan's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

/**
 * What the page shows beside the scans: the sender it names as `partnerName`, the recipient, the place chosen for
 * the delivery ("Placering"), the booked services ("Booket services") and the packages' weights, in kilograms.
 */
function shipmentDetails(shipment: Record<string, unknown>, packages: readonly unknown[]): Partial<CarrierResult> {
  const recipient = isRecord(shipment.recipient) ? shipment.recipient : {};
  const [sender, name, note] = [text(shipment.partnerName, 160), text(recipient.name, 160), text(shipment.placement, 200)];
  const address = [text(recipient.address, 160), text(recipient.address2, 160),
    [cleanScalar(recipient.postalcode, 20), text(recipient.city, 80)].filter(Boolean).join(' ')].filter(Boolean).join('\n');
  const service = (Array.isArray(shipment.services) ? shipment.services : []).slice(0, 10)
    .map((booked) => (isRecord(booked) ? text(booked.scdescription, 120) : '')).filter(Boolean).join(', ');
  const weights = packages.map((parcel) => (isRecord(parcel) ? parcel.weight : null));
  const weight = weights.every((value) => typeof value === 'number' && value > 0) ? Math.round(weights.reduce<number>((sum, value) => sum + Number(value), 0) * 100) / 100 : 0;
  return {
    ...(sender ? { sender_name: sender } : {}), ...(name ? { receiver_name: name } : {}), ...(address ? { receiver_address: address } : {}),
    ...(note ? { delivery_note: note } : {}), ...(service ? { service_name: service } : {}), ...(weight > 0 ? { weight_kg: weight } : {}),
  };
}

/**
 * The shipment's reply: the scans of all its packages newest first, once each, and the shipment's stage by
 * its `deliveryStatus`, with what `shipmentDetails` reads. The order reference, the packages' contents,
 * photos, signatures and coordinates stay out.
 */
export function parseBftReply(body: string, raw: string): CarrierResult {
  const number = normalizeBftNumber(raw);
  let shipment: unknown;
  try {
    shipment = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(shipment)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment`);
  const id = cleanScalar(shipment.shipmentId, 80);
  if (!id) throw new SchemaError(PROVIDER, `${PROVIDER} returned a shipment without its id`);
  if (id.toUpperCase() !== number.toUpperCase()) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another shipment`);
  const packages = shipment.packages ?? [];
  if (!Array.isArray(packages) || packages.length > MAX_PACKAGES) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of packages`);
  const status = shipment.deliveryStatus ?? null;
  if (status !== null && (typeof status !== 'number' || !Number.isInteger(status))) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid shipment status`);
  }

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const parcel of packages) {
    if (!isRecord(parcel)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid package`);
    const scans = parcel.statuses ?? [];
    if (!Array.isArray(scans)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of scans`);
    for (const scan of scans) {
      if (!isRecord(scan)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan`);
      const description = text(scan.comments, 300);
      if (!description) continue;
      const when = readClock(scan.dateTime);
      if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid scan time`);
      // The packages of one shipment share most scans.
      const key = JSON.stringify([when, description]);
      if (seen.has(key)) continue;
      seen.add(key);
      if (events.length >= MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many scans`);
      const worded = classifyWording(description, 'in_transit');
      events.push({ ...when, description, ...(worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
    }
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first, as the page sorts them; the reply's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  const coded = status === null ? undefined : bftDeliveryStage(String(status));
  const lead = leadingScan(events, statusMap);
  const stage = coded ?? (lead?.stage as Stage | undefined);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: coded ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...shipmentDetails(shipment, packages),
    // The day and hours the page shows under its headline, whose meaning before a delivery no reply has shown.
    ...(stage === 'delivered' ? {} : unreadEstimates({ currentStatusDate: shipment.currentStatusDate, currentStatusTime: shipment.currentStatusTime })),
    events,
  };
}
