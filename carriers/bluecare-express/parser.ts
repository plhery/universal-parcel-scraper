import { load, type CheerioAPI } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, textFromHtml } from '../../core/transport/index.js';
import { bluecareStage } from './status.js';

export const PROVIDER = 'bluecare-express';
export const BLUECARE_TRACKER = 'https://www.bluecare.express/Tracking';
// A long history is about 50 kB of page.
export const BLUECARE_MAX_BYTES = 512 * 1024;

/** BCE, two letters, ten digits and YQ: the shape of every reference its tracker answers. */
export const BLUECARE_REFERENCE = /^BCE[A-Z]{2}\d{10}YQ$/;

/** The tracker's page for a reference. */
export const bluecareTrackingUrl = (number: string): string => `${BLUECARE_TRACKER}?trackingReference=${encodeURIComponent(number)}`;

/** The reference uppercased and without spaces, as the tracker reads it. */
export function normalizeBluecareNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.replace(/\s/g, '').toUpperCase() : '';
  if (!BLUECARE_REFERENCE.test(number)) {
    throw new InvalidInputError(PROVIDER, 'Bluecare Express tracking references are BCE, two letters, ten digits and YQ');
  }
  return number;
}

const NOT_FOUND = /Unfortunately, we(?:'|&#x27;|&#39;|’)re unable to provide any information for this Parcel/;
const CHALLENGE = /captcha|cf-chl|challenge-platform|Just a moment|Attention Required|Access denied|verify you are human/i;
const MAX_ROWS = 300;

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// "Latest update: Sunday, Aug 25" over the newest scans, "Monday, Oct 25" over older days.
const DAY = /^(?:Latest update:\s*)?(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\s+(\d{1,2})$/;
const CLOCK = /^(\d{1,2}):([0-5]\d)\s*(AM|PM)$/i;
// The weekday and the date repeat together within 28 years.
const CALENDAR_CYCLE_YEARS = 28;

/**
 * A day header's date. The page gives the weekday, month and day without a year: the year is
 * the latest whose calendar gives that weekday on that day, no later than `notAfter`.
 */
function dayOf(text: string, notAfter: string): string {
  const match = DAY.exec(text);
  if (!match) throw new SchemaError(PROVIDER, 'Bluecare Express returned an unreadable day');
  const weekday = WEEKDAYS.indexOf(match[1]!) + 1;
  const month = MONTHS.indexOf(match[2]!.slice(0, 3)) + 1;
  const from = Number(notAfter.slice(0, 4));
  for (let year = from; year > from - CALENDAR_CYCLE_YEARS; year -= 1) {
    const day = calendarDay(year, month, Number(match[3]));
    if (day && day <= notAfter && DateTime.fromISO(day, { zone: 'UTC' }).weekday === weekday) return day;
  }
  throw new SchemaError(PROVIDER, 'Bluecare Express returned a day that no calendar gives');
}

function clockOf(text: string): string {
  const match = CLOCK.exec(text);
  const hour = match ? Number(match[1]) : 0;
  if (!match || hour < 1 || hour > 12) throw new SchemaError(PROVIDER, 'Bluecare Express returned an invalid scan time');
  const hours = (hour % 12) + (match[3]!.toUpperCase() === 'PM' ? 12 : 0);
  return `${String(hours).padStart(2, '0')}:${match[2]}:00`;
}

/**
 * A scan's place. The page writes the delivery address's line as "[GB] TOWN, POSTCODE", or
 * "[TOWN STATE] , ZIP": only the town and the country code are kept, never the postcode.
 */
function placeOf(text: string): { location?: string; country?: string } {
  const line = /^\[([^\]]{1,80})\]\s*(.*)$/.exec(text);
  if (!line) return text ? { location: text } : {};
  const [bracket, rest] = [clean(line[1]), clean(line[2])];
  if (!/^[A-Z]{2}$/.test(bracket)) return bracket ? { location: bracket } : {};
  const town = clean(rest.includes(',') ? rest.slice(0, rest.lastIndexOf(',')) : rest);
  return { location: town ? `${town}, ${bracket}` : bracket, country: bracket };
}

interface Scans { events: CarrierEvent[]; delivery?: string; service?: string; country?: string }

/** The scans, newest first as the page lists them, each under the day header above it. */
function scansOf($: CheerioAPI, number: string, readAt: number): Scans {
  const nodes = $('.a-expander-container .a-color-alternate-background .a-text-bold, .a-expander-container .ship-track-time-grid').toArray();
  if (nodes.length > MAX_ROWS * 2) throw new SchemaError(PROVIDER, 'Bluecare Express returned too many scans');
  // No scan is later than the day after the lookup, wherever it was made.
  let notAfter = DateTime.fromMillis(readAt, { zone: 'UTC' }).plus({ days: 1 }).toISODate()!;
  let day: string | undefined;
  const out: Scans = { events: [] };
  for (const node of nodes) {
    const row = $(node);
    if (row.hasClass('a-text-bold')) {
      day = dayOf(clean(row.text(), 80), notAfter);
      notAfter = day;
      continue;
    }
    if (!day) throw new SchemaError(PROVIDER, 'Bluecare Express returned a scan before its day');
    const column = row.find('.ship-track-grid-responsive-column');
    // The page escapes the carrier's apostrophes twice ("We&#39;re").
    const description = textFromHtml(clean(column.children('span').first().text(), 500), 500);
    if (!description) throw new SchemaError(PROVIDER, 'Bluecare Express returned a scan without a wording');
    const place = placeOf(clean(column.find('.a-color-secondary').first().text(), 200));
    const staged = bluecareStage(description);
    out.events.push({
      local_time: `${day}T${clockOf(clean(row.find('.ship-track-grid-fixed-column').first().text(), 20))}`,
      description,
      ...(place.location ? { location: place.location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    });
    out.country ??= place.country;
    // "Tracking #: TBA…" or "Carrier: UPS 3 Day Select®, Tracking #: 1Z…": the delivering carrier's number.
    const handover = clean(column.find('.ship-track-grid-subtext').text(), 200);
    const delivery = /Tracking #:\s*([A-Z0-9]{4,40})$/.exec(handover)?.[1];
    out.service ??= /^Carrier:\s*(.*\p{L}.*?)\s*,\s*Tracking #:/u.exec(handover)?.[1];
    if (delivery && delivery !== number) out.delivery ??= delivery;
  }
  return out;
}

export function parseBluecare(html: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeBluecareNumber(raw);
  if (typeof html !== 'string' || !html.includes('Bluecare Express Ltd')) {
    if (typeof html === 'string' && CHALLENGE.test(html)) throw new ChallengeError(PROVIDER, 'Bluecare Express answered with a verification page');
    throw new SchemaError(PROVIDER, 'Bluecare Express answered with a page that is not its tracker');
  }
  const $ = load(html);
  const heading = clean($('h1.shipTrackPageHeading').first().text(), 100);
  if (!heading) {
    // "Tracking Details for Parcel <number>." over the notice that it knows nothing of it.
    const asked = /^Tracking Details for Parcel (\S{1,64})\.$/.exec(clean($('main h2').first().text(), 120))?.[1];
    if (asked === number && NOT_FOUND.test(html)) throw new NotFoundError(PROVIDER, 'Bluecare Express has no parcel under this reference');
    throw new SchemaError(PROVIDER, 'Bluecare Express returned a page without the parcel asked');
  }
  const script = /var trackingReference = '([^']{1,64})';/.exec(html)?.[1];
  if (heading !== `Track Package: ${number}` || script !== number) {
    throw new SchemaError(PROVIDER, 'Bluecare Express answered for another reference');
  }

  const scans = scansOf($, number, readAt);
  if (scans.events.length === 0) {
    throw new NoHistoryError(PROVIDER, 'Bluecare Express shows the parcel without dated scans', {
      reason: 'listed', deliveryTrackingNumber: scans.delivery });
  }
  const newest = scans.events[0]!;
  // The progress bar names the state; its plain "on the way" gives way to the newest scan,
  // which can already say the parcel was delivered or is going back.
  const label = clean($('.ship-track-large-horizontal-widget .latest-event-status').first().text(), 100);
  const progress = label ? bluecareStage(label) : undefined;
  const state: { stage?: Stage; source?: string; text: string } = newest.stage && (!progress || progress.stage === 'in_transit')
    ? { stage: newest.stage as Stage, source: newest.stage_source, text: newest.description! }
    : progress ? { ...progress, text: label } : { text: newest.description! };
  // Beside the progress bar: the recipient's town and postcode, and below it where a delivered parcel was left.
  const bar = $('.ship-track-large-horizontal-widget .delivery-status');
  const address = clean(bar.find('.delivery-address').first().text(), 200);
  const note = state.stage === 'delivered' ? clean(bar.find('.summary-text').first().text(), 300) : '';
  return {
    status: state.stage ? languageStageStatus(state.stage) : 'unknown',
    ...(state.stage ? { current_stage: state.stage, current_stage_source: state.source } : {}),
    last_status_text: state.text,
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    ...(scans.country ? { destination_country: scans.country } : {}),
    ...(scans.delivery ? { delivery_tracking_number: scans.delivery } : {}),
    ...(scans.service ? { service_name: scans.service } : {}),
    ...(/\p{L}|\d/u.test(address) ? { receiver_address: address } : {}),
    ...(note ? { delivery_note: note } : {}),
    events: scans.events,
  };
}
