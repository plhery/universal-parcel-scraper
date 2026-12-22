import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { palletOnlineMappedStage, palletOnlineStage, statusMap } from './status.js';

export const CARRIER = 'palletonline';
export const PROVIDER = 'PalletOnline';
// The order page is about 150 kB, most of it scripts and styles.
export const PALLETONLINE_MAX_BYTES = 1024 * 1024;

// An order ID: a letter for the service followed by digits, as the help pages put it. The ones
// seen are a letter and eight digits.
const ORDER_ID = /^[A-Z]\d{6,10}$/;
// A scan day's heading: "Friday 4 July 2025".
const DAY = /^(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day (\d{1,2}) ([A-Z][a-z]+) (\d{4})$/;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// A scan's 12-hour time: "9:56am".
const TIME = /^(\d{1,2}):(\d{2})\s*([ap])m$/i;
// A weight as the shipment card gives it: "100 kg".
const WEIGHT = /^(\d{1,6}(?:\.\d+)?)\s*kg$/i;
// Firewall and bot check pages, which could stand in for the order page.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|\/cdn-cgi\/challenge-platform\/|_Incapsula_Resource|<title>\s*(?:Just a moment|Attention Required|Access Denied)/i;
const MAX_ROWS = 300;

/** A PalletOnline order ID as typed: a letter and its digits. */
export function normalizePalletOnlineNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!ORDER_ID.test(number)) throw new InvalidInputError(PROVIDER, 'PalletOnline order IDs are a letter followed by digits');
  return number;
}

function invalid(message: string): never {
  throw new SchemaError(PROVIDER, message);
}

/** A scan day's heading as a checked calendar day. */
function dayOf(heading: string): string {
  const match = DAY.exec(heading);
  const month = match ? MONTHS.indexOf(match[2]!) + 1 : 0;
  const day = match && month ? calendarDay(Number(match[3]), month, Number(match[1])) : null;
  if (!day) invalid('PalletOnline returned a scan day it does not usually write');
  return day;
}

/** A scan's 12-hour time on its day as a wall clock. The page names no zone. */
function wallClock(day: string, time: string): string {
  const match = TIME.exec(time);
  const hour = Number(match?.[1]);
  if (!match || hour < 1 || hour > 12 || Number(match[2]) > 59) invalid('PalletOnline returned a scan with an invalid time');
  const hours = (hour % 12) + (match[3]!.toLowerCase() === 'p' ? 12 : 0);
  return `${day}T${String(hours).padStart(2, '0')}:${match[2]}:00`;
}

/** One text node's wording; a missing or repeated one is a changed page. */
function only($: CheerioAPI, found: Cheerio<AnyNode>, what: string, maxLength = 120): string {
  if (found.length !== 1) invalid(`PalletOnline returned an order page without its ${what}`);
  return clean($(found).text(), maxLength);
}

/** The scans, newest first as the page lists them, once each. A day's scans keep the page's order. */
function scans($: CheerioAPI, list: Cheerio<AnyNode>): CarrierEvent[] {
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const block of list.children('.tr_dayblock').toArray()) {
    const day = dayOf(only($, $(block).find('h3.tr_day'), 'scan day', 40));
    for (const row of $(block).children('.tr_lin').toArray()) {
      const description = only($, $(row).find('strong'), 'scan title');
      if (!description) invalid('PalletOnline returned a scan without its title');
      const local_time = wallClock(day, only($, $(row).find('.trDate'), 'scan time', 16));
      const key = `${local_time} ${description}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const staged = palletOnlineStage(description);
      events.push({ local_time, description, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
    }
  }
  if (events.length > MAX_ROWS) invalid('PalletOnline returned an oversized scan list');
  return events;
}

/** The shipment card's rows by their label: "Service", "Collected", "Delivered", "Pallets", "Weight". */
function shipmentRows($: CheerioAPI): Map<string, Cheerio<AnyNode>> {
  const rows = new Map<string, Cheerio<AnyNode>>();
  for (const row of $('.pol_td_ship ul.book_info > li').toArray()) {
    const label = clean($(row).children('span').first().text(), 40).toLowerCase();
    if (label) rows.set(label, $(row));
  }
  return rows;
}

/** A row's value: its text without its label. */
function rowValue(row: Cheerio<AnyNode> | undefined): string {
  if (!row) return '';
  const copy = row.clone();
  copy.children('span').first().remove();
  return clean(copy.text(), 120);
}

/**
 * PalletOnline's order page, `palletonline.co.uk/track-order-details?ref={booking}`, which its
 * tracker opens for an order ID without a login: the order ID and service, a headline with the
 * progress rail (Booked, Collected, In transit, Out for delivery, Delivered), the scans by day,
 * newest first, and a shipment card with the service, the collection and delivery days, the
 * delivery town, the pallets and the weight. The proof of delivery and the delivery address wait
 * for the delivery postcode and are not read. Each scan's title is read; the sentence under it
 * explains the title and is not.
 */
export function parsePalletOnline(html: string, raw: string): CarrierResult {
  const number = normalizePalletOnlineNumber(raw);
  const $ = load(html);
  const hero = $('section.pol_td header.pol_td_hero');
  if (hero.length !== 1) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'PalletOnline answered with a verification page');
    invalid('PalletOnline returned a page that is not an order page');
  }
  const id = normalizeTrackingNumber(only($, hero.find('.pol_td_hero_id .pol_td_hero_job strong'), 'order ID', 40));
  // A booking that opens another order names another shipment.
  if (id !== number) throw new IndeterminateError(PROVIDER, 'PalletOnline answered for another order');

  const headline = clean(hero.find('h1').first().text(), 120);
  const current = hero.find('.pol_td_journey_step.is-current .pol_td_journey_label');
  const rail = current.length === 1 ? palletOnlineMappedStage(clean(current.text(), 60)) : undefined;
  const list = $('.pol_td_scans .tr_list');
  if (list.length > 1) invalid('PalletOnline returned two scan lists');
  const events = list.length ? scans($, list) : [];

  // The shipment card's delivery town is where the newest delivery scan took place.
  const card = shipmentRows($);
  const town = clean(card.get('delivered')?.find('.pol_td_town').first().text() ?? '', 80);
  const delivery = events.find((event) => event.stage === 'delivered');
  if (town && delivery) delivery.location = town;

  // The headline settles a delivery; otherwise the newest staged scan leads, and the rail without one.
  const settled = palletOnlineMappedStage(headline) === 'delivered' || rail === 'delivered';
  const lead = leadingScan(events, statusMap);
  const decided: ClassifiedWording | null = settled ? { stage: 'delivered', source: 'carrier_map' }
    : lead?.stage ? { stage: lead.stage as Stage, source: lead.stage_source ?? 'carrier_map' }
      : rail ? { stage: rail, source: 'carrier_map' } : null;
  if (!events.length && !decided) throw new NoHistoryError(PROVIDER, 'PalletOnline lists the order without a scan', { reason: 'listed' });

  const newest = events[0];
  const service = clean(hero.find('.pol_td_hero_id > em').first().text(), 60) || rowValue(card.get('service'));
  const weight = WEIGHT.exec(rowValue(card.get('weight')));
  const kilograms = weight ? Number(weight[1]) : Number.NaN;
  return {
    status: decided ? languageStageStatus(decided.stage) : 'unknown',
    ...(decided ? { current_stage: decided.stage, current_stage_source: decided.source } : {}),
    // A scan that says more than the headline leads, unless the headline settles a stage it does not give.
    last_status_text: (newest && (!settled || newest.stage === 'delivered') ? newest.description : headline) || null,
    last_update: null,
    ...(newest ? { last_update_local: newest.local_time! } : {}),
    ...(service ? { service_name: service } : {}),
    ...(Number.isFinite(kilograms) && kilograms > 0 ? { weight_kg: kilograms } : {}),
    ...(newest ? {} : { summary_only: true }),
    events,
  };
}
