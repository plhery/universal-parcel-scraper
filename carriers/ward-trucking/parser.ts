import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { Element } from 'domhandler';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { windowEstimate } from '../../core/result/window.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { wardStage } from './status.js';

export const PROVIDER = 'ward-trucking';
// A shipment's page is about 26 kB, most of it the site around the tracking.
export const WARD_MAX_BYTES = 512 * 1024;

// A PRO as Ward prints it, its three-digit terminal and seven digits; the tracker also takes
// eleven digits, a zero after the terminal, and shows them in the printed form.
const PRINTED = /^(\d{3})(\d{7})$/;
const LONG = /^(\d{3})0(\d{7})$/;
// The tracker's status line for a PRO it does not hold.
const NOT_FOUND = /^Pro is not in Ward system$/i;
// A firewall or bot check's page, which could stand in for the tracker's.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected|403 Forbidden)|_cf_chl_opt|cf-turnstile|\/cdn-cgi\/challenge-platform\/|requested URL was rejected|_Incapsula_Resource/i;
// A movement's clock: "01/22/2025 11:20 AM", a wall clock without a zone.
const CLOCK = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{1,2}):(\d{2}) ([AP]M)$/i;
const DAY = /^(\d{2})\/(\d{2})\/(\d{4})$/;
// The consignee's signature, a row beside the delivery's own: who signed.
const SIGNATURE = /^Received by\b\s*(.*?)\.?$/i;
// A delivery appointment and its day: "New delivery appointment - 031225.", month, day and year.
const APPOINTMENT = /^New delivery appointment - (\d{2})(\d{2})(\d{2})\.?$/i;
const APPOINTED = /^(?:New delivery appointment|Delivery appointment change)\b/i;
// The hours of the appointment, on the page beside it: "08:00 - 16:00".
const APPOINTED_HOURS = /^(\d{2}:\d{2}) - (\d{2}:\d{2})$/;
const CENTER = /^(\S.*?) Service Center$/i;
const POUNDS = /^\d{1,6}(?:\.\d+)?$/;
const POUNDS_TO_KG = 0.453_592_37;
const MAX_ROWS = 300;
// A stage the status line settles over the newest movement.
const SETTLED = new Set<Stage>(['delivered', 'returned', 'exception']);

/** A PRO as asked, and as Ward prints it: `TTT-NNNNNNN`. */
export interface WardNumber { number: string; pro: string }

function printed(number: string): string | null {
  const match = PRINTED.exec(number) ?? LONG.exec(number);
  return match ? `${match[1]}-${match[2]}` : null;
}

/** A Ward PRO: ten digits, dashed or not after the terminal, or the eleven-digit form. */
export function wardNumber(raw: string): WardNumber {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  const pro = printed(number);
  if (!pro) throw new InvalidInputError(PROVIDER, 'Ward PROs are a three-digit terminal and seven digits');
  return { number, pro };
}

/** "01/22/2025" and "11:20 AM" as a wall clock; Ward gives no zone. */
function wallClock(value: string): string | null {
  const match = CLOCK.exec(value);
  if (!match) return null;
  const hour = Number(match[4]);
  if (hour < 1 || hour > 12) return null;
  // UTC only checks the calendar fields. No offset is assigned.
  const parsed = DateTime.fromObject({ year: Number(match[3]), month: Number(match[1]), day: Number(match[2]),
    hour: (hour % 12) + (match[6]!.toUpperCase() === 'PM' ? 12 : 0), minute: Number(match[5]) }, { zone: 'UTC' });
  return parsed.isValid ? parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") : null;
}

function calendarDay(value: string): string | null {
  const match = DAY.exec(value);
  if (!match) return null;
  const parsed = DateTime.fromObject({ year: Number(match[3]), month: Number(match[1]), day: Number(match[2]) }, { zone: 'UTC' });
  return parsed.isValid ? parsed.toISODate() : null;
}

/** The labelled fields, "Due Date........: 01/15/2025", by their label without its dots. */
function fields($: CheerioAPI, group: Cheerio<Element>): Map<string, string> {
  const found = new Map<string, string>();
  group.find('p > strong').each((_, node) => {
    const label = clean($(node).text(), 80).replace(/[\s.:]+$/, '');
    const line = $(node).parent().clone();
    line.find('strong').remove();
    if (label && !found.has(label)) found.set(label, clean(line.text(), 120));
  });
  return found;
}

/** Where a movement was: "Charlotte, NC 28213", or the town of a service center. */
function placeOf(place: string): string {
  return CENTER.exec(place)?.[1] ?? place;
}

/** A party's lines under "From" or "To": the name, the street, the town with its state, then the ZIP code. */
function party($: CheerioAPI, group: Cheerio<Element>, label: string): string[] {
  const heading = group.find('label').filter((_, node) => clean($(node).text(), 20) === label).first();
  return heading.nextAll('p').toArray().map(node => clean($(node).text(), 120)).filter(Boolean);
}

/** The movements, newest first, without the signature, and who signed. */
function movements($: CheerioAPI, group: Cheerio<Element>): { events: CarrierEvent[]; signer: string } {
  const rows = group.find('div.movementclass');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Ward returned an oversized history');
  const events: CarrierEvent[] = [];
  let signer = '';
  for (const node of rows.toArray()) {
    const label = $(node).children('label');
    if (label.length !== 1) throw new SchemaError(PROVIDER, 'Ward changed its movements');
    const [clock = '', ...where] = clean(label.text(), 200).split('—');
    const row = $(node).clone();
    row.children('label').remove();
    const description = clean(row.text(), 300);
    // A page without movements carries one empty row.
    if (!clock.trim() && !where.join('').trim() && !description) continue;
    const local_time = wallClock(clean(clock, 40));
    if (!local_time || !description) throw new SchemaError(PROVIDER, 'Ward returned a movement without its clock and wording');
    const signature = SIGNATURE.exec(description);
    if (signature) { signer ||= signature[1]!; continue; }
    const location = placeOf(clean(where.join('—'), 120));
    const staged = wardStage(description);
    events.push({ local_time, ...(location ? { location } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  // The page lists the newest first; a list the other way round is turned.
  return { events: events.length > 1 && events[0]!.local_time! < events.at(-1)!.local_time! ? events.reverse() : events, signer };
}

function weightKg(value: string | undefined): number | null {
  const pounds = value && POUNDS.test(value) ? Number(value) : Number.NaN;
  return Number.isFinite(pounds) && pounds > 0 ? Math.round(pounds * POUNDS_TO_KG * 1000) / 1000 : null;
}

/**
 * The page `wardtlctools.com/wardtrucking/traceshipment/create?pro=` renders for one PRO: the PRO
 * as Ward prints it, the status line, the shipper's and consignee's names and addresses, the
 * pickup, due and delivery days, the delivery appointment, pieces, handling units, weight in
 * pounds, the BOL and PO numbers, the requested services and the movements, newest first, each a
 * wall clock, a place and a wording. The signature row names who signed; the shipper's address and
 * the references are not read. A PRO Ward does not hold comes back with the status "Pro is not in Ward
 * system" and one empty movement.
 */
export function parseWard(html: string, raw: string): CarrierResult {
  const { pro } = wardNumber(raw);
  const $ = load(html);
  const groups = $('div.visible_group');
  if (groups.length !== 1) {
    if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Ward answered with a block page');
    throw new SchemaError(PROVIDER, groups.length ? 'Ward answered for several shipments' : 'Ward did not return a tracking page');
  }
  const group = groups.first();

  const heading = /^Pro Numbers:\s*(\S+)$/i.exec(clean(group.find('h3').first().text(), 80));
  if (!heading) throw new SchemaError(PROVIDER, 'Ward returned a page without its PRO');
  if (printed(normalizeTrackingNumber(heading[1]!)) !== pro) throw new IndeterminateError(PROVIDER, 'Ward answered for another shipment');

  const lines = group.find('p.result').toArray().map(node => /^Status:\s*(.*)$/i.exec(clean($(node).text(), 200)))
    .filter(match => match !== null);
  if (lines.length !== 1) throw new SchemaError(PROVIDER, 'Ward returned a page without its status');
  const status = lines[0]![1]!.trim();
  if (NOT_FOUND.test(status)) throw new NotFoundError(PROVIDER);

  const { events, signer } = movements($, group);
  const headline: ClassifiedWording | null = status ? wardStage(status) : null;
  if (!events.length && !status) throw new NoHistoryError(PROVIDER, 'Ward lists the PRO without movements', { reason: 'listed' });
  // A status line it does not explain, alone, could be a notice rather than the shipment's status.
  if (!events.length && !headline) throw new IndeterminateError(PROVIDER, 'Ward answered with a status line and no movements');

  // The status line settles a delivery, and a shipment without a staged movement; otherwise
  // the newest staged movement is ahead of it.
  const scanned = events.find(event => event.stage);
  const settled = headline !== null && (SETTLED.has(headline.stage) || !scanned);
  const decided = settled ? headline : scanned ? { stage: scanned.stage as Stage, source: scanned.stage_source! } : null;
  const field = fields($, group);
  const newest = events[0];
  const [sender] = party($, group, 'From');
  const [receiver, ...address] = party($, group, 'To');
  const delivered = decided?.stage === 'delivered';
  // An appointment made with the consignee replaces the due day, until a later movement changes it without naming a day.
  const appointments = events.filter(event => APPOINTED.test(event.description!));
  const appointment = appointments.filter(event => event.local_time === appointments[0]!.local_time)
    .map(event => APPOINTMENT.exec(event.description!)).find(match => match);
  const appointed = appointment ? calendarDay(`${appointment[1]}/${appointment[2]}/20${appointment[3]}`) : null;
  const hours = APPOINTED_HOURS.exec(field.get('Delivery Appt Time') ?? '');
  const slot = appointed && hours && hours[1]! < hours[2]!
    ? windowEstimate(`${appointed} ${hours[1]}`, `${appointed} ${hours[2]}`).expected_delivery : null;
  return {
    status: decided ? languageStageStatus(decided.stage) : 'unknown',
    ...(decided ? { current_stage: decided.stage, current_stage_source: decided.source } : {}),
    last_status_text: status || newest?.description || null,
    last_update: null,
    ...(newest ? { last_update_local: newest.local_time } : {}),
    // Before the delivery, the day of its appointment with its hours, else the day Ward has the shipment due.
    expected_delivery: delivered ? null : slot ?? appointed ?? calendarDay(field.get('Due Date') ?? ''),
    weight_kg: weightKg(field.get('Weight')),
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    // The street, then the town with its ZIP code.
    ...(address.length ? { receiver_address: [...address.slice(0, -2), address.slice(-2).join(' ')].join('\n') } : {}),
    ...(delivered && signer ? { signed_by: signer } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
