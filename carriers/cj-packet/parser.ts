import { DateTime, FixedOffsetZone } from 'luxon';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { USPS_ROUTING_BARCODE, uspsPackageIdentifier } from '../../core/detection/usps.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean, textFromHtml } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { cjPacketCurrentStage, cjPacketStage, cjPacketStageWording, cjPacketSummary } from './status.js';

export const PROVIDER = 'CJ Packet';
// A long history is under ten kilobytes.
export const CJ_PACKET_MAX_BYTES = 512 * 1024;
// `cj-packet-1`'s layout: CJP, or LWP on the LuWei Express line, two or three letters, ten digits and YQ.
const NUMBER = /^(?:CJP|LWP)[A-Z]{2,3}\d{10}YQ$/;
const WALL_CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const STAMP = /^\d{1,15}$/;
// The place a relayed line can open with, such as "[US,SAMPLE CITY,ST]".
const PLACE = /^\[([^\]]{1,120})\]\s*/;
// An e-mail address, with the "or" that joins it to the phone before it.
const EMAIL = /(?:\s+or\s+)?[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gi;
// Who took a delivered parcel, after the delivery's own words: "Package delivered, signed by Sample Person".
const RECEIVER = /[,;:.\-–]\s*(?:signed(?: for)? by|signatory|received by|recibido por|entregado a)\b\s*:?\s*([^,;]+)/i;
// The steps that move a parcel on from a delivery.
const MOVES: ReadonlySet<string | undefined> = new Set(['accepted', 'in_transit', 'customs', 'out_for_delivery']);
const MAX_SHIPMENTS = 50;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** A CJ Packet number, in capitals as the tracker needs it; anything else is not one CJ Packet issues. */
export function normalizeCjPacketNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'CJ Packet numbers are CJP or LWP, two or three letters, ten digits and YQ');
  return number;
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `CJ Packet returned an invalid ${key}`);
  return clean(value, maxLength);
}

// The line CJ writes itself when the label is made, without a timestamp, by a clock on UTC: the forwarder's receipt of
// the order's data at the same second stands eight hours later on China's.
const LABEL_LINE = /^label created\. warehouse is processing this order\b/i;

/** A scan's wording as the tracker writes it, with the courier's contact and phone, and without e-mail addresses. */
export function cjPacketWording(activity: string): string {
  return clean(activity.replace(EMAIL, ' ').replace(/\s+([,，;；.。])/g, '$1'))
    .replace(/^[\s,，;；:]+|[\s,，;；:\-–]+$/g, '');
}

/**
 * A scan's clock. `eventTime` is the scanning site's wall clock and
 * `eventTimestamp`, when the forwarder sends one, the same moment in epoch
 * milliseconds, which the page shows instead. Their difference is the site's
 * offset, so such a scan is returned at it. A scan without one, or whose two
 * clocks do not differ by an offset a clock can have, keeps its wall clock.
 */
function scanClock(row: Record<string, unknown>): { time: string } | { local_time: string } {
  const wall = text(row, 'eventTime', 32);
  const local = wall.replace(' ', 'T');
  // Parsing in UTC checks the calendar digits only.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  // Luxon rolls 24:00:00 over to the next day; only a clock that reads back unchanged is kept.
  if (!WALL_CLOCK.test(wall) || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'CJ Packet returned an invalid scan time');
  }
  const raw = row.eventTimestamp;
  if (raw === null || raw === undefined || raw === '') return { local_time: local };
  const stamp = typeof raw === 'number' ? raw : typeof raw === 'string' && STAMP.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(stamp) || stamp <= 0) throw new SchemaError(PROVIDER, 'CJ Packet returned an invalid scan timestamp');
  const minutes = (parsed.toMillis() - stamp) / 60_000;
  if (!Number.isInteger(minutes) || minutes % 15 !== 0 || minutes < -12 * 60 || minutes > 14 * 60) return { local_time: local };
  const time = DateTime.fromMillis(stamp, { zone: FixedOffsetZone.instance(minutes) }).toISO({ suppressMilliseconds: true });
  return time ? { time } : { local_time: local };
}

function projectRow(row: Record<string, unknown>): { key: string; event: CarrierEvent; signatory?: string } | null {
  // The page writes the line out as HTML.
  const activity = textFromHtml(text(row, 'activity', 1000), 1000);
  const place = PLACE.exec(activity);
  const description = cjPacketWording(place ? activity.slice(place[0].length) : activity);
  const staged = cjPacketStage(description);
  const signatory = staged?.stage === 'delivered' ? clean(RECEIVER.exec(cjPacketStageWording(description))?.[1], 120) : '';
  const stated = scanClock(row);
  const clock = 'local_time' in stated && LABEL_LINE.test(description) ? { time: `${stated.local_time}Z` } : stated;
  // A line left empty says nothing to keep.
  if (!description) return null;
  const location = text(row, 'location', 200) || clean(place?.[1], 120);
  const event: CarrierEvent = {
    ...clock,
    description,
    ...(location ? { location } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  return { key: JSON.stringify([clock, description, location]), event, ...(signatory ? { signatory } : {}) };
}

// JiaYou's row giving a parcel its courier's number, sixteen digits; another number there is one of JiaYou's own references.
const ASSIGNED = /^New tracking number assigned:?\s*(\d{16})$/i;

/** A scan at a state alone, "CA, US", and one at a town of it, "CHINO,CA,US" or "COPPELL,TX,75019,US". */
const US_STATE = /^([A-Z]{2}),\s*US$/;
const US_TOWN = /^[^,]+,\s*([A-Z]{2})(?:,\s*\d{5}(?:-\d{4})?)?,\s*US$/;

/** The tracker can list a last-mile scan twice, at its town and at the town's state: the town says it all. */
function withoutStateCopies(events: readonly CarrierEvent[]): CarrierEvent[] {
  const scan = (event: CarrierEvent, state: string): string => JSON.stringify([event.time ?? event.local_time, event.description, state]);
  const towns = new Set(events.flatMap((event) => {
    const state = US_TOWN.exec(event.location ?? '')?.[1];
    return state ? [scan(event, state)] : [];
  }));
  return events.filter((event) => {
    const state = US_STATE.exec(event.location ?? '')?.[1];
    return !state || !towns.has(scan(event, state));
  });
}

/**
 * The destination courier's number from the reply's last-mile field, which reads
 * "Updating" until the courier has given one, else from the newest row that assigns one,
 * and that courier when the reply names one the catalog knows whose rules fit the number.
 * A USPS routing barcode gives its package identifier.
 */
function handoff(shipment: Record<string, unknown>, events: readonly CarrierEvent[], number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const stated = normalizeTrackingNumber(text(shipment, 'lastTrackNumber', 64)).toUpperCase();
  const compact = /\d/.test(stated) ? stated : events.map((event) => ASSIGNED.exec(event.description!)?.[1]).find(Boolean) ?? '';
  const reference = USPS_ROUTING_BARCODE.test(compact) ? uspsPackageIdentifier(compact) ?? '' : compact;
  if (!/^(?=.*\d)[A-Z0-9]{4,40}$/.test(reference) || reference === number) return {};
  const partner = carrierIdFromPartner(text(shipment, 'providerEnName', 80), text(shipment, 'providerUrl', 500));
  const named = partner && partner !== 'cj-packet' && (detectCarrierMatch(reference).candidates as string[]).includes(partner);
  return { ...(named ? { delivery_carrier: partner } : {}), delivery_tracking_number: reference };
}

/** The shipment's summary code: a whole number, or nothing. */
function summaryCode(shipment: Record<string, unknown>): number | undefined {
  const code = shipment.status;
  if (code === null || code === undefined) return undefined;
  if (typeof code !== 'number' || !Number.isSafeInteger(code)) throw new SchemaError(PROVIDER, 'CJ Packet returned an invalid status');
  return code;
}

/**
 * The reply of the tracking page's `POST /cj-logistics-api/refactoring/cjpacket/track`
 * for one number. An unknown number is an empty list. The tracker also finds a
 * shipment by its forwarder's or its courier's number, so a shipment counts
 * only when its own CJ Packet number is the one asked. The order's references
 * and the courier company's phone are never read.
 */
export function parseCjPacket(payload: unknown, raw: string): CarrierResult {
  const number = normalizeCjPacketNumber(raw);
  if (!isRecord(payload) || typeof payload.success !== 'boolean') throw new SchemaError(PROVIDER, 'CJ Packet returned an invalid envelope');
  if (!payload.success) throw new IndeterminateError(PROVIDER, 'CJ Packet did not complete the lookup');
  const shipments = payload.data;
  if (!Array.isArray(shipments) || shipments.length > MAX_SHIPMENTS) throw new SchemaError(PROVIDER, 'CJ Packet returned an invalid shipment list');
  // The page shows "No tracking info found." for an empty list.
  if (!shipments.length) throw new NotFoundError(PROVIDER);
  const own = shipments.filter((shipment) => {
    if (!isRecord(shipment) || typeof shipment.cjTrackNumber !== 'string') {
      throw new SchemaError(PROVIDER, 'CJ Packet returned a shipment without its number');
    }
    return normalizeTrackingNumber(clean(shipment.cjTrackNumber, 64)).toUpperCase() === number;
  }) as Record<string, unknown>[];
  if (!own.length) throw new IndeterminateError(PROVIDER, 'CJ Packet answered for another shipment');
  if (own.length > 1) throw new IndeterminateError(PROVIDER, 'CJ Packet answered with several shipments for the number');
  const shipment = own[0]!;

  const rows = shipment.trackEvent ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'CJ Packet returned a shipment with invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'CJ Packet returned an oversized history');
  const seen = new Set<string>();
  const listed: CarrierEvent[] = [];
  const signers = new Map<CarrierEvent, string>();
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'CJ Packet returned an invalid scan');
    const scan = projectRow(row);
    if (!scan || seen.has(scan.key)) continue;
    seen.add(scan.key);
    listed.push(scan.event);
    if (scan.signatory) signers.set(scan.event, scan.signatory);
  }

  const events = withoutStateCopies(listed);

  const code = summaryCode(shipment);
  const summary = code === undefined ? undefined : cjPacketSummary(code);
  const service = text(shipment, 'logisticsName', 80);
  // The shop CJ sends the order for.
  const shop = typeof shipment.shopName === 'string' ? clean(shipment.shopName, 80) : '';
  const country = text(shipment, 'destCountryCode', 8).toUpperCase();
  const facts = {
    ...(service ? { service_name: service } : {}),
    ...(/\p{L}/u.test(shop) ? { sender_name: shop } : {}),
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...handoff(shipment, events, number),
  };
  if (!events.length) {
    // A shipment without scans keeps the status the tracker gives it.
    if (!summary) throw new NoHistoryError(PROVIDER);
    return { status: languageStageStatus(summary.stage), current_stage: summary.stage, current_stage_source: 'carrier_map',
      last_status_text: text(shipment, 'statusDescription', 80) || summary.wording, provider_code: String(code),
      last_update: null, expected_delivery: null, ...facts, summary_only: true, events: [] };
  }

  // Newest first, as the page lists them by wall clock: scans at different
  // offsets are not all instants, so the reply's order stands.
  const newest = events[0]!;
  const scanned = events.find((event) => event.stage);
  const stage = cjPacketCurrentStage(summary, scanned?.stage as Stage | undefined);
  const source = stage === scanned?.stage ? scanned?.stage_source : 'carrier_map';
  // A delivery's moment is its delivered scan's, when that scan has an offset;
  // the summary alone, or a wall clock, gives none.
  const deliveredAt = stage === 'delivered' && scanned?.stage === 'delivered' ? scanned.time : undefined;
  // Who took the parcel: the newest delivery that names them, of its scans since the parcel last moved.
  const deliveries = stage === 'delivered' ? events.slice(Math.max(0, events.findIndex((event) => event.stage === 'delivered'))) : [];
  const moved = deliveries.findIndex((event) => MOVES.has(event.stage));
  const signatory = deliveries.slice(0, moved < 0 ? undefined : moved).map((event) => signers.get(event)).find(Boolean);
  // A summary ahead of the scans says the status in its own words: the newest scan's would name an earlier step at
  // the summary's stage ("Order information has been received" as Dispatched).
  const said = summary && stage !== scanned?.stage ? text(shipment, 'statusDescription', 80) || summary.wording : newest.description!;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source ?? 'carrier_map' } : {}),
    last_status_text: said,
    last_update: newest.time ?? null,
    ...(newest.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(signatory ? { signed_by: signatory } : {}),
    ...facts,
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
