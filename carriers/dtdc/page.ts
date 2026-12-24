import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import type { ClassifiedStatus } from '../../core/status/index.js';
import { countryCode, zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { normalizeDtdcNumber } from './parser.js';
import { dtdcStatus } from './status.js';

const PROVIDER = 'DTDC';
// DTDC's network is in India; the page prints its scans on India's clock.
const ZONE = 'Asia/Kolkata';
const RETURN_INITIATED = /^return (?:- )?initiated$/i;
const REATTEMPT = /^reattempt initiated$/i;

/** The day of a "Delivery by Tuesday, 15 Dec" title, whose year is the one with that weekday, this scan's or the next. */
function plannedDay(title: string, scanned: string): string | null {
  const text = /^Delivery by ([A-Z][a-z]+, \d{1,2} [A-Z][a-z]{2})$/.exec(title)?.[1];
  if (!text) return null;
  const year = Number(scanned.slice(0, 4));
  return [year, year + 1].map(each => DateTime.fromFormat(`${text} ${each}`, 'cccc, d LLL yyyy', { zone: 'UTC', locale: 'en-US' }))
    .find(day => day.isValid)?.toISODate() ?? null;
}

/** The town a scan happened in, which the page writes in its label or its line only: "Dispatched from PUNE", "Received at PUNE Processing Centre". */
function scanTown(label: string, line: string, origin: string): string | undefined {
  if (/^received at origin processing cent(?:er|re)$/i.test(line)) return origin || undefined;
  return (/^(?:dispatched from|arrived at|received at) (?!origin\b|destination\b|processing\b|delivery\b)(.+)$/i.exec(label) ?? /^received at (?!origin |destination )(.+) (?:processing|delivery) cent(?:er|re)$/i.exec(line)
    ?? /^(?:shipment )?arrived at (.+)$/i.exec(line))?.[1];
}

/** The two ends the page names above the scans, each a town, a postcode and a country: "PUNE, 411021, INDIA". */
function ends(items: { label: string; value: string }[]): { origin: string; address?: string; country?: string } {
  const parts = (name: string) => (items.find(item => item.label === name)?.value ?? '').split(',').map(part => part.trim()).filter(Boolean);
  const [origin = ''] = parts('Origin:');
  const destination = parts('Destination:');
  const country = countryCode(destination.at(-1));
  if (country) destination.pop();
  return { origin: /\d/.test(origin) || countryCode(origin) ? '' : origin, ...(destination.length ? { address: destination.join(', ') } : {}), ...(country ? { country } : {}) };
}

/**
 * The shipment page www.dtdc.com shows after its picture check. Its header names the waybill and the
 * sender's reference; the page keeps a copy of the history for each of its states, and the shown one
 * is marked active. A scan has a label, a time and a line; a remark has a time and a line only.
 * The current scan heads the list and is repeated below it, except a delivery.
 * Without the shipment, the page repeats the number after its notice.
 */
export function parseDtdcPage(html: string, trackingNumber: string): CarrierResult {
  const requested = normalizeDtdcNumber(trackingNumber);
  const $ = load(html);
  const notice = $('.notfound').first();
  if (notice.length) {
    const echoed = clean(notice.clone().children().remove().end().text().replace(/^[\s:]+/, ''), 64);
    if (normalizeTrackingNumber(echoed) !== requested) throw new SchemaError(PROVIDER, 'DTDC returned a different shipment');
    throw new NotFoundError(PROVIDER, 'DTDC has no details for this shipment');
  }
  const header = $('.tracking-header').first();
  const references = [clean(header.find('.awb-text').first().text().replace(/^\s*AWB:/i, ''), 64), clean(header.find('.ref-number').first().text().replace(/^#/, ''), 64)]
    .filter(Boolean).map(normalizeTrackingNumber);
  if (!references.includes(requested)) throw new SchemaError(PROVIDER, 'DTDC returned a different shipment');
  const active = $('.state-container.active');
  if (active.length !== 1) throw new SchemaError(PROVIDER, 'DTDC changed its shipment page');
  const items = active.find('.timeline .timeline-item, .timeline .timeline-item-middle');
  if (items.length > 1000) throw new SchemaError(PROVIDER, 'DTDC returned an oversized history');
  const { origin, address, country } = ends(active.find('.location-bar .location-item').toArray()
    .map(item => ({ label: clean($(item).find('.location-label').text(), 40), value: clean($(item).find('.location-value').text(), 200) })));
  const scans: { event: CarrierEvent; mapped: ClassifiedStatus | undefined; label: string }[] = [];
  const seen = new Map<string, CarrierEvent>();
  items.each((_, item) => {
    const label = clean($(item).find('.timeline-status, .timeline-status-middle').first().text(), 200);
    const description = clean($(item).find('.timeline-description, .timeline-description-middle').first().text(), 500) || label;
    if (!description) return;
    const time = zonedTime($(item).find('.timeline-date, .timeline-date-middle').first().text(), 'MMM dd, yyyy hh:mma', ZONE, { locale: 'en-US' });
    if (!time) throw new SchemaError(PROVIDER, 'DTDC returned an invalid event time');
    // The label goes first, as a scan's line can still name an earlier step.
    const mapped = dtdcStatus(label, description);
    const event: CarrierEvent = { description, time: time.iso, ...(mapped ? { stage: mapped.stage } : {}) };
    const key = JSON.stringify(event);
    const known = seen.get(key);
    const location = known?.location ?? scanTown(label, description, origin);
    if (location) (known ?? event).location = location;
    if (!known) { seen.set(key, event); scans.push({ event, mapped, label }); }
  });
  // The page lists the newest first; a stable sort keeps its order among scans of one minute.
  scans.sort((a, b) => Date.parse(b.event.time!) - Date.parse(a.event.time!));
  // The return moves under its own waybill: once it is initiated, a centre's scan here is no step towards the
  // recipient, until DTDC tries again.
  let returning = false;
  for (const scan of [...scans].reverse()) {
    if (RETURN_INITIATED.test(scan.label)) returning = true;
    else if (REATTEMPT.test(scan.label) || scan.mapped?.stage === 'out_for_delivery' || scan.mapped?.stage === 'delivered') returning = false;
    else if (returning && scan.mapped?.stage === 'in_transit') {
      scan.mapped = { status: 'exception', stage: 'exception' };
      Object.assign(scan.event, { stage: 'exception', provider_leg: 'return' });
    }
  }
  const newest = scans[0];
  if (!newest) throw new SchemaError(PROVIDER, 'DTDC returned a shipment without scans');
  const { event: last, mapped } = newest;
  const events = scans.map(scan => scan.event);
  const planned = returning || mapped?.stage === 'delivered' ? null
    : plannedDay(clean(active.find('.main-status-title').first().text(), 100), last.time!);
  return { status: mapped?.status ?? 'unknown', ...(mapped ? { current_stage: mapped.stage } : {}),
    last_status_text: last.description!, last_update: last.time!, timezone: ZONE,
    ...(address ? { receiver_address: address } : {}), ...(country ? { destination_country: country } : {}),
    ...(planned ? { expected_delivery: planned } : {}), ...(mapped?.stage === 'delivered' ? { delivered_at: last.time! } : {}),
    ...(events.length > 100 ? { history_truncated: true } : {}), events: events.slice(0, 100) };
}
