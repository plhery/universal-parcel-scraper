import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { Element } from 'domhandler';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields, type NamedCourier } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { ecourierStage } from './status.js';

export const PROVIDER = 'eCourier';
// The tracking page is about fifty kilobytes with its history.
export const ECOURIER_MAX_BYTES = 1024 * 1024;

// The tracking form's check is ECR or BL and eleven characters or more. ECR
// IDs have digits after the prefix; no BL ID has been published.
const NUMBER = /^(?:ECR\d{8,20}|BL[A-Z0-9]{9,30})$/;
// Bangladesh keeps one zone, without daylight saving time.
const ZONE = 'Asia/Dhaka';
// A day heading, as "Tuesday, March 3 2026", and a scan's minute, as "2:05 pm".
const DAY = /^[A-Z][a-z]+, [A-Z][a-z]+ \d{1,2} \d{4}$/;
const MINUTE = /^(?:0?[1-9]|1[0-2]):[0-5]\d [ap]m$/i;
const CLOCK_FORMAT = 'cccc, LLLL d yyyy h:mm a';
// A scan's detail line, as "Location: Uttara Branch (D7) - Dhaka".
const DETAIL = /^(Name|Location|Group)\s*:\s*(.*)$/i;
// A run of nine or more digits, with spaces, brackets, dots or hyphens
// between them, as phone numbers are written.
const PHONE = /(?<![A-Z\d])\+?\d(?:[\s().-]{0,2}\d){8,}(?![A-Z\d])/gi;
// Bot checks and block pages a CDN or firewall could put in place of the page.
const BLOCKED = /_cf_chl_opt|cf-turnstile|g-recaptcha|hcaptcha|_Incapsula_Resource|AwsWafIntegration|awswaf\.com|<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected|403 Forbidden)/i;
const MAX_DAYS = 200;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** An eCourier ID as its tracking form takes it, in capitals; anything else is not one eCourier issues. */
export function normalizeEcourierNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'eCourier IDs are ECR followed by digits, or start with BL');
  return number;
}

/** Text without phone numbers. */
function scrubbed(text: string, maxLength: number): string {
  return clean(text.replace(PHONE, '').replace(/\s+\)/g, ')').replace(/\(\)/g, ''), maxLength).replace(/^[\s,;:\-–]+|[\s,;:\-–]+$/g, '');
}

/** A scan's wall clock in Dhaka time, from its day heading and its minute. */
function scanClock(day: string, minute: string): { time: string; at: number } {
  if (!DAY.test(day) || !MINUTE.test(minute)) throw new SchemaError(PROVIDER, 'eCourier returned an invalid scan time');
  const zoned = firstOccurrence(DateTime.fromFormat(`${day} ${minute}`, CLOCK_FORMAT, { zone: ZONE, locale: 'en-US' }));
  // Luxon refuses a weekday that does not fall on the date.
  if (!zoned.isValid) throw new SchemaError(PROVIDER, 'eCourier returned an invalid scan time');
  return { time: zoned.toISO({ suppressMilliseconds: true }), at: zoned.toMillis() };
}

/**
 * The lines under a scan's status, split at its line breaks: "Name: …",
 * "Location: …" and "Group: …". The page writes the label inside or outside
 * the bold value depending on the day.
 */
function details($: CheerioAPI, box: Cheerio<Element>, status: Element): Map<string, string> {
  const lines = [''];
  box.contents().each((_, node) => {
    if (node === status) return;
    if ($(node).is('br')) lines.push('');
    else lines[lines.length - 1] += $(node).text();
  });
  const found = new Map<string, string>();
  for (const line of lines) {
    const match = DETAIL.exec(clean(line, 400));
    if (match && !found.has(match[1]!.toLowerCase())) found.set(match[1]!.toLowerCase(), match[2]!);
  }
  return found;
}

interface Scan { event: CarrierEvent; at: number; order: number; rider?: NamedCourier }

/** The rider of a delivery scan: an agent, as "Name (phone)" on the way and "Name (staff number)" once delivered. */
function riderOf(lines: Map<string, string>): NamedCourier | undefined {
  if (!/^agent$/i.test(clean(lines.get('group'), 40))) return undefined;
  const written = clean(lines.get('name'), 160);
  const name = clean(written.replace(/\s*\(.*$/, ''), 120);
  const phone = clean(written.match(PHONE)?.[0], 30);
  return /\p{L}/u.test(name) ? { name, ...(phone ? { phone } : {}) } : undefined;
}

/**
 * One scan: its status in bold, its minute, its location and the rider of a
 * delivery. The staff member or branch another scan names, and the group they
 * belong to, are not kept.
 */
function scanOf($: CheerioAPI, row: Element, day: string, order: number): Scan {
  const minute = clean($(row).children('h4').first().text(), 20);
  const box = $(row).children('div').first();
  const status = box.children('b').first();
  const description = scrubbed(status.text(), 200);
  if (!box.length || !status.length || !description) throw new SchemaError(PROVIDER, 'eCourier returned a scan without its status');
  const when = scanClock(day, minute);
  const lines = details($, box, status[0]!);
  const location = scrubbed(lines.get('location') ?? '', 160);
  const staged = ecourierStage(description);
  const rider = staged && ['out_for_delivery', 'delivered'].includes(staged.stage) ? riderOf(lines) : undefined;
  return {
    event: {
      time: when.time, description, ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    },
    at: when.at, order, ...(rider ? { rider } : {}),
  };
}

/** The scans, newest first, once each: the page lists some twice. */
function history($: CheerioAPI, content: Cheerio<Element>): Scan[] {
  const days = content.find('.track-info > ul > li').toArray();
  if (days.length > MAX_DAYS) throw new SchemaError(PROVIDER, 'eCourier returned an oversized history');
  const seen = new Set<string>();
  const scans: Scan[] = [];
  let order = 0;
  for (const day of days) {
    // The day is the group's own text, before its list of scans.
    const heading = clean($(day).contents().filter((_, node) => node.nodeType === 3).text(), 60);
    for (const row of $(day).children('ul').children('li').toArray()) {
      if (order >= MAX_ROWS) throw new SchemaError(PROVIDER, 'eCourier returned an oversized history');
      const scan = scanOf($, row, heading, order++);
      const identity = JSON.stringify([scan.event.time, scan.event.description, scan.event.location ?? '']);
      if (seen.has(identity)) continue;
      seen.add(identity);
      scans.push(scan);
    }
  }
  // The page lists the scans newest first; a tie keeps its order.
  return scans.sort((a, b) => b.at - a.at || a.order - b.order);
}

/** The newest rider the scans name, with the phone an earlier scan gives for them. */
function courierOf(scans: readonly Scan[]): Pick<CarrierResult, 'courier_name' | 'courier_phone'> {
  // The round of a parcel that went back is its merchant's.
  if (scans.some(({ event }) => event.stage === 'returned')) return {};
  const riders = scans.flatMap(({ rider }) => (rider ? [rider] : []));
  const name = riders[0]?.name;
  return courierFields([riders.find((rider) => rider.name === name && rider.phone) ?? riders[0]]);
}

/** A value of the package information list, by its label. */
function info($: CheerioAPI, content: Cheerio<Element>, label: string): string {
  const item = content.find('.track-order-info li').toArray()
    .find((li) => clean($(li).children('span').first().text(), 80).toLowerCase() === label);
  if (!item) return '';
  const copy = $(item).clone();
  copy.children('span').first().remove();
  return clean(copy.text(), 80);
}

/**
 * The delivery information's two entries: the merchant, whose name is kept,
 * then the recipient with their address. The address names its area and thana
 * on one line and ends with the city and its postcode, which go on the next.
 */
function partiesOf($: CheerioAPI, content: Cheerio<Element>): Pick<CarrierResult, 'sender_name' | 'receiver_name' | 'receiver_address'> {
  const entries = content.find('.track-delivery-info li').toArray();
  if (entries.length !== 2) return {};
  const merchant = scrubbed($(entries[0]).children('span').first().text(), 120);
  const entry = $(entries[1]).clone();
  const name = scrubbed(entry.children('span').first().text(), 120);
  entry.children('span').first().remove();
  const written = scrubbed(entry.text(), 300);
  const city = /,\s*City:\s*([^,]+)$/i.exec(written);
  const address = city ? [clean(written.slice(0, city.index), 300), clean(city[1], 80)].filter(Boolean).join('\n') : written;
  return { ...(merchant ? { sender_name: merchant } : {}), ...(name ? { receiver_name: name } : {}), ...(address ? { receiver_address: address } : {}) };
}

/**
 * eCourier's tracking page for one ID. A known parcel gets its package
 * information, naming the ID, and its scans grouped by day; an unknown one
 * gets "No Result Found" in its place.
 */
export function parseEcourier(html: string, raw: string): CarrierResult {
  const number = normalizeEcourierNumber(raw);
  const $ = load(html);
  const section = $('section.track');
  const content = section.find('.track-content');
  if (!content.length) {
    if (/^No Result Found$/i.test(clean(section.find('.track-not-found h3').text(), 80))) throw new NotFoundError(PROVIDER);
    if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'eCourier answered with a block page');
    throw new SchemaError(PROVIDER, 'eCourier did not return a tracking result');
  }
  if (content.length !== 1) throw new SchemaError(PROVIDER, 'eCourier returned several tracking results');
  const shown = clean(content.find('.track-content-heading h4 strong').first().text(), 80);
  if (!shown) throw new SchemaError(PROVIDER, 'eCourier returned a result without its ID');
  if (normalizeTrackingNumber(shown) !== number) throw new IndeterminateError(PROVIDER, 'eCourier answered for another ID');

  const scans = history($, content);
  const events = scans.map(({ event }) => event);
  if (!events.length) throw new NoHistoryError(PROVIDER);
  const newest = events[0]!;
  const current = events.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  const service = info($, content, 'delivery type');
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: null,
    ...(service ? { service_name: service } : {}),
    ...partiesOf($, content),
    ...courierOf(scans),
    ...(stage === 'delivered' ? { delivered_at: current!.time } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
