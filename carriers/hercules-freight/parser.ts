import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { Element } from 'domhandler';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { herculesStage, herculesStepStage } from './status.js';

export const PROVIDER = 'hercules-freight';
// A shipment's page is about 110 kB, most of it the site around the tracking.
export const HERCULES_MAX_BYTES = 1024 * 1024;
// The page labels its history's clocks "Central Standard Time": its terminal system's clock.
export const HERCULES_ZONE = 'America/Chicago';

const NUMBER = /^\d{8}$/;
// The tracker's answer for a PRO it does not hold, which echoes the PRO.
const NOT_FOUND = /^Invalid PRO# number\s*-\s*(\S+)$/i;
// Its notice for a value that is not a PRO.
const MALFORMED = /PRO Number must be 8 digits/i;
// A firewall or bot check's page, which could stand in for the tracker's.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected|403 Forbidden)|Sucuri WebSite Firewall|sucuri_cloudproxy_js|Access from your Country was disabled|_cf_chl_opt|cf-turnstile/i;
// A history row's clock, "07-10-2025 11:57:47", and the clock the row says it was entered for, which is not read.
const ENTRY = /^\d{2}-\d{2}-\d{4} \d{2}:\d{2}:\d{2}$/;
const ENTERED_FOR = /\s*Entered for:.*$/i;
const MAX_ROWS = 500;
// A stage the status settles over the newest milestone.
const SETTLED = new Set<Stage>(['delivered', 'returned', 'exception']);

/**
 * The history's notes the adapter keeps, and the words it keeps of them. The rest of a note
 * names the route, driver, manifest, trailer or status change; the notes it leaves name customers
 * and drivers or record the terminal system's own work.
 */
const MILESTONES: readonly (readonly [RegExp, (match: RegExpExecArray) => string])[] = [
  [/^PICKUP ASSIGNED TO DRIVER\b/i, () => 'PICKUP ASSIGNED'],
  [/^PICKUP COMPLETED$/i, () => 'PICKUP COMPLETED'],
  [/^Pro loaded on Trailer\b.*?\b([A-Z]{2,3}) to ([A-Z]{2,3})$/, (match) => `Pro loaded on Trailer ${match[1]} to ${match[2]}`],
  [/^Manifest #?\d+ status changed to Arrive, destination ([A-Z]{2,3})$/i, (match) => `Manifest status changed to Arrive, destination ${match[1]}`],
  [/^Pro on Hold\b/i, () => 'Pro on Hold'],
  [/^Appt Change: (Appt scheduled for [A-Z][a-z]{2} \d{1,2}, \d{4}(?: between \d{1,2}:\d{2}[AP]M and \d{1,2}:\d{2}[AP]M)?)$/i, (match) => match[1]!],
  [/^Pro Closed for Local Delivery\b/i, () => 'Pro Closed for Local Delivery'],
  [/^Pro Dispatched for Local Delivery\b/i, () => 'Pro Dispatched for Local Delivery'],
  [/^Pro Delivered\b/i, () => 'Pro Delivered'],
];
const APPOINTMENT_DAY = /^Appt scheduled for ([A-Z][a-z]{2} \d{1,2}, \d{4})/;

/** A Hercules PRO: eight digits, which the tracker takes with an optional dash. */
export function herculesNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Hercules PROs are eight digits');
  return number;
}

/** The value beside a label of the result's summary: "Status", "Delivery Date". */
function summaryValue($: CheerioAPI, scope: Cheerio<Element>, label: string): Cheerio<Element> | null {
  const heading = scope.find('p.th').filter((_, node) => clean($(node).text(), 60) === label);
  if (heading.length > 1) throw new SchemaError(PROVIDER, 'Hercules repeated its shipment summary');
  const value = heading.next('p.td');
  return heading.length && value.length ? value : null;
}

/** The kept milestones of the shipping history, newest first. */
function milestones($: CheerioAPI, page: Cheerio<Element>): CarrierEvent[] {
  const table = page.find('#divToPrint2 .shippingHistoryToggleSlide table');
  if (table.length > 1) throw new SchemaError(PROVIDER, 'Hercules repeated its shipping history');
  const rows = table.find('tr').filter((_, node) => $(node).children('td').length === 3);
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Hercules returned an oversized history');
  const events: CarrierEvent[] = [];
  for (const node of rows.toArray()) {
    const cells = $(node).children('td');
    const entry = clean(cells.eq(1).text(), 40);
    const note = clean(cells.eq(2).text(), 500).replace(ENTERED_FOR, '');
    const time = ENTRY.test(entry) ? zonedTime(entry, 'MM-dd-yyyy HH:mm:ss', HERCULES_ZONE) : null;
    if (!time) throw new SchemaError(PROVIDER, 'Hercules returned a history row without its clock');
    for (const [pattern, words] of MILESTONES) {
      const match = pattern.exec(note);
      if (!match) continue;
      const description = words(match);
      const staged = herculesStage(description);
      events.push({ time: time.iso, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
      break;
    }
  }
  return events;
}

/** The day of the newest delivery appointment, "Appt scheduled for Jul 10, 2025 …". */
function appointmentDay(events: readonly CarrierEvent[]): string | null {
  for (const event of events) {
    const day = APPOINTMENT_DAY.exec(event.description ?? '')?.[1];
    if (!day) continue;
    const parsed = DateTime.fromFormat(day, 'LLL d, yyyy', { zone: 'UTC', locale: 'en-US' });
    return parsed.isValid ? parsed.toISODate() : null;
  }
  return null;
}

/**
 * The page Hercules' Track Shipment form returns for one PRO: a progress strip, the PRO, its
 * status, the delivery date and time and who received the shipment, a customs history, the
 * terminal system's shipping history with clocks in Central time, and delivery images. Guests
 * see the shipping history's tab hidden and its print copy removed, though the page carries it.
 * The adapter reads the strip, the status, the delivery clock, who received the shipment and the
 * history's milestones it knows, in its own shortened words; the other notes, which name
 * customers, drivers and routes, are not read. A PRO it does not hold comes back with "Invalid PRO# number"
 * and the PRO.
 */
export function parseHercules(html: string, raw: string): CarrierResult {
  const number = herculesNumber(raw);
  const $ = load(html);
  const result = $('#trackShipmentResultPage');
  if (result.length !== 1) {
    if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Hercules answered with a block page');
    throw new SchemaError(PROVIDER, 'Hercules did not return a tracking result');
  }
  const shown = result.find('#divToPrint1');
  if (!shown.length) {
    const notice = NOT_FOUND.exec(clean(result.find('p').first().text(), 120));
    if (notice) {
      if (normalizeTrackingNumber(notice[1]!) !== number) throw new IndeterminateError(PROVIDER, 'Hercules answered for another PRO');
      throw new NotFoundError(PROVIDER);
    }
    if (MALFORMED.test($('.alertNote').text())) throw new InvalidInputError(PROVIDER, 'Hercules did not take the PRO');
    // The form's page with an empty result: the post ran no lookup.
    if (!clean(result.text(), 40)) throw new IndeterminateError(PROVIDER, 'Hercules returned its form without a result');
    throw new SchemaError(PROVIDER, 'Hercules returned a result without the shipment');
  }

  const header = /^PRO Number\s*(\S+)$/i.exec(clean(result.find('#divToPrint2 .divTrackShipmentheader').first().text(), 60));
  if (!header) throw new SchemaError(PROVIDER, 'Hercules returned a shipment without its PRO');
  if (normalizeTrackingNumber(header[1]!) !== number) throw new IndeterminateError(PROVIDER, 'Hercules answered for another PRO');

  const status = clean(summaryValue($, shown, 'Status')?.text() ?? '', 80);
  const done = result.find('.track-shipment-flow li.complete h6').last();
  const step: ClassifiedWording | null = done.length ? herculesStepStage(clean(done.text(), 60)) : null;
  const headline = step ?? (status ? herculesStepStage(status) : null);
  const events = milestones($, result);
  if (!events.length && !status && !headline) throw new NoHistoryError(PROVIDER, 'Hercules lists the PRO without a status', { reason: 'listed' });

  // The strip and the status settle a delivery, and a shipment without a staged milestone;
  // otherwise the newest staged milestone is ahead of them.
  const scanned = events.find(event => event.stage);
  const settled = headline !== null && (SETTLED.has(headline.stage) || !scanned);
  const decided = settled ? headline : scanned ? { stage: scanned.stage as Stage, source: scanned.stage_source! } : null;
  const delivered = decided?.stage === 'delivered';
  const deliveryClock = summaryValue($, shown, 'Delivery Date')?.find('span').toArray().map(node => clean($(node).text(), 20)).join(' ') ?? '';
  const deliveredAt = delivered && deliveryClock ? zonedTime(deliveryClock, 'MM/dd/yyyy HH:mm', HERCULES_ZONE) : null;
  const signer = delivered ? clean(summaryValue($, shown, 'Shipment received by')?.text() ?? '', 120) : '';
  const newest = events[0];
  return {
    status: decided ? languageStageStatus(decided.stage) : 'unknown',
    ...(decided ? { current_stage: decided.stage, current_stage_source: decided.source } : {}),
    last_status_text: status || newest?.description || null,
    last_update: newest?.time ?? deliveredAt?.iso ?? null,
    expected_delivery: delivered ? null : appointmentDay(events),
    delivered_at: deliveredAt?.iso ?? null,
    ...(/\p{L}{2}/u.test(signer) ? { signed_by: signer } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
