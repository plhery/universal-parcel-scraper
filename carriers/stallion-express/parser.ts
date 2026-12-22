import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime, type ParsedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { stallionOwnScan, stallionStage } from './status.js';

export const PROVIDER = 'Stallion Express';
// The page with a shipment's details and some twenty scans is about forty kilobytes.
export const STALLION_MAX_BYTES = 512 * 1024;
/** What the page shows once its lookup is answered: the shipment, or a message in its place. */
export const STALLION_ANSWER = '.shipment-tracking .tracking-result, .shipment-tracking .tracking-message';
// Stallion's shipment code: the shipping day, year first, and four letters or
// digits. Its own label prints the code behind SE.
const SHIP_CODE = /^\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[0-9A-Z]{4}$/;
// The page's message for a number the tracker does not know.
const NOT_FOUND = /^No matching shipment found\b/;
// Stallion stamps Intelcom's scans with Intelcom's UTC clock read as Toronto time.
const RELAY_ZONE = 'America/Toronto';
const MAX_ROWS = 300;
const MAX_EVENTS = 100;

export interface StallionNumber {
  /** The number as the tracker is asked for it. */
  readonly number: string;
  /** The shipment code without SE. */
  readonly shipCode: string;
}

/** A Stallion shipment code, bare or behind SE; anything else is a number Stallion does not issue. */
export function normalizeStallionNumber(raw: string): StallionNumber {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  const shipCode = number.startsWith('SE') ? number.slice(2) : number;
  if (!SHIP_CODE.test(shipCode)) {
    throw new InvalidInputError(PROVIDER, 'Stallion Express shipment codes are a six-digit date and four letters or digits, bare or behind SE');
  }
  return { number, shipCode };
}

/** Intelcom's clock back from Stallion's stamp: the stamp's Toronto wall time is the UTC one. */
function relayedClock(stamp: ParsedTime): ParsedTime | null {
  const wall = DateTime.fromMillis(stamp.timestamp, { zone: RELAY_ZONE });
  const { year, month, day, hour, minute, second, millisecond } = wall;
  const utc = DateTime.fromObject({ year, month, day, hour, minute, second, millisecond }, { zone: 'utc' });
  const iso = utc.isValid ? utc.toISO({ suppressMilliseconds: true }) : null;
  return iso ? { iso, timestamp: utc.toMillis() } : null;
}

interface Scan {
  readonly event: CarrierEvent & { time: string; description: string };
  readonly at: number;
  readonly index: number;
}

interface Row { readonly description: string; readonly location: string; readonly stamp: string }

function projectScan(row: Row, index: number, carrier: string): Scan | null {
  const { description, location, stamp } = row;
  // The partner's own label announcement can come undated; it moved nothing.
  if (!stamp || !description) return null;
  const parsed = explicitOffsetTime(stamp);
  if (!parsed) throw new SchemaError(PROVIDER, 'Stallion Express returned a scan without a UTC time');
  const relayed = carrier.toLowerCase() === 'intelcom' && !stallionOwnScan(description);
  const time = relayed ? relayedClock(parsed) : parsed;
  if (!time) throw new SchemaError(PROVIDER, 'Stallion Express returned an invalid scan time');
  const classified = stallionStage(description);
  return {
    event: {
      time: time.iso,
      description,
      // A bare country code is the label's country, not where a scan happened.
      ...(location && !/^[A-Z]{2}$/.test(location) ? { location } : {}),
      ...(classified ? { stage: classified.stage, stage_source: classified.source } : {}),
    },
    at: time.timestamp,
    index,
  };
}

/** The delivering partner whose tracker Stallion links to, unless Stallion names another one beside the link. */
function deliveryPartner(name: string, url: string): string | undefined {
  const linked = url ? carrierIdFromPartner('', url) : null;
  if (!linked || linked === 'stallion-express') return undefined;
  return !name || carrierIdFromPartner(name, url) === linked ? linked : undefined;
}

/**
 * The tracking page once its lookup is answered. The page shows the shipment's status, its details and its
 * scans, and the partner's tracking number in place of Stallion's code. An SE number counts only when it is
 * the one shown, and a code that is shown with a partner's link is another shipment's partner number.
 * `missing` says the lookup answered 404. The ship-to town and province are never read.
 */
export function parseStallionPage(html: string, raw: string, missing = false): CarrierResult {
  const { number, shipCode } = normalizeStallionNumber(raw);
  const $ = load(html);
  const shown = $('.shipment-tracking .tracking-result');
  const message = clean($('.shipment-tracking .tracking-message').first().text(), 200);
  if (missing) {
    if (!shown.length && NOT_FOUND.test(message)) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, 'Stallion Express no longer words its unknown-number answer');
  }
  if (shown.length !== 1) throw new SchemaError(PROVIDER, 'Stallion Express returned a page without the shipment');

  const details = new Map<string, string>();
  shown.find('dl > div').each((_index, row) => {
    details.set(clean($(row).children('dt').text(), 40), clean($(row).children('dd').text(), 200));
  });
  const status = clean(shown.find('.tracking-status').text(), 200);
  const tracking = normalizeTrackingNumber((details.get('Tracking number') ?? '').replace(/\s*↗$/, ''));
  if (!tracking || !shown.find('h3').length) throw new SchemaError(PROVIDER, 'Stallion Express returned a shipment without its number');
  const link = shown.find('dl a[href]').attr('href')?.slice(0, 500) ?? '';
  if (number === shipCode && tracking === number && link) {
    throw new IndeterminateError(PROVIDER, 'Stallion Express found another shipment by its partner number');
  }
  if (number !== shipCode && tracking !== number) throw new SchemaError(PROVIDER, 'Stallion Express returned another tracking number');

  const carrier = details.get('Carrier') ?? '';
  const listed = shown.find('ol.tracking-events > li').toArray();
  if (listed.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Stallion Express returned an oversized history');
  const seen = new Set<string>();
  const scans: Scan[] = [];
  listed.forEach((element, index) => {
    const row = $(element);
    const scan = projectScan({ description: clean(row.children('strong').text(), 500), location: clean(row.children('span').text(), 200),
      stamp: row.children('time').attr('datetime') ?? '' }, index, carrier);
    if (!scan) return;
    const key = JSON.stringify([scan.at, scan.event.description, scan.event.location ?? '']);
    if (seen.has(key)) return;
    seen.add(key);
    scans.push(scan);
  });
  // Newest first by instant; equal ones keep the page's order.
  scans.sort((left, right) => right.at - left.at || left.index - right.index);

  // A receipt after the parcel moved on is the next depot's or the partner's, not its acceptance.
  let moved = false;
  for (const scan of [...scans].reverse()) {
    const stage = scan.event.stage as Stage | undefined;
    if (stage === 'accepted' && moved) scan.event.stage = 'in_transit';
    if (stage && !['registered', 'accepted', 'exception'].includes(stage)) moved = true;
  }

  const events = scans.map((scan) => scan.event);
  const service = details.get('Service') ?? '';
  const partner = deliveryPartner(carrier, link);
  const country = (details.get('Destination') ?? '').split(',').pop()?.trim() ?? '';
  const shipment = {
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    ...(partner ? { delivery_carrier: partner } : {}),
    ...(/^[A-Z0-9]{4,40}$/.test(tracking) && tracking !== number ? { delivery_tracking_number: tracking } : {}),
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
  };
  const newest = events[0];
  if (!newest) {
    // Older shipments keep their last status and no scan.
    const named = stallionStage(status);
    if (!status || !named) throw new NoHistoryError(PROVIDER);
    return {
      status: languageStageStatus(named.stage), current_stage: named.stage, current_stage_source: named.source,
      last_status_text: status, last_update: null, summary_only: true, ...shipment, events: [],
    };
  }
  // A partner's label announcement after Stallion took the parcel is no step back.
  const current = events.find((event) => event.stage && event.stage !== 'registered')
    ?? events.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source! } : {}),
    last_status_text: newest.description,
    last_update: newest.time,
    ...shipment,
    ...(stage === 'delivered' ? { delivered_at: current!.time } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
