import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/index.js';
import { blueSkyRow } from './status.js';

export const PROVIDER = 'blue-sky-courier';
// The tracking page is a few kilobytes with its view state.
export const BLUE_SKY_MAX_BYTES = 512 * 1024;

const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{4,20}$/;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
// "06/Mar/2026 … Forwarded To Wardha": a row's day, then its wording, before the row's contact button.
const ROW = /<p>\s*(\d{2})\/([A-Za-z]{3})\/(\d{4})((?:&nbsp;|\s)+)([^<]{1,200}?)\s*<samp\b/g;
const BOOKED = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/;
const MAX_ROWS = 200;

/** A docket number for Blue Sky Courier's tracker. */
export function normalizeBlueSkyNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 40 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Enter the Blue Sky Courier docket number');
  return number;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

function dayOf(day: string, month: string, year: string): string | null {
  const index = MONTHS.indexOf(month.toUpperCase());
  return index < 0 ? null : calendarDay(Number(year), index + 1, Number(day));
}

const span = (html: string, id: string): string | undefined => {
  const match = new RegExp(`<span id="${id}">([^<]*)</span>`).exec(html);
  return match ? textFromHtml(match[1], 200) : undefined;
};

function eventOf(localTime: string, wording: string): CarrierEvent {
  const row = blueSkyRow(wording);
  const worded = row ? undefined : classifyWording(wording, 'in_transit');
  const stage: Stage | undefined = row?.stage ?? (worded && worded.source !== 'none' ? worded.stage : undefined);
  return {
    local_time: localTime, description: wording,
    ...(row ? { provider_code: row.code } : {}),
    ...(row?.location ? { location: row.location } : {}),
    ...(stage ? { stage, stage_source: row ? 'carrier_map' : worded!.source } : {}),
  };
}

/**
 * Reads the tracker's page for one docket: the booking and the dated rows under it, newest first.
 * Rows carry a day only and no zone. The proof of delivery behind its button is not asked.
 */
export function parseBlueSky(html: string, number: string): CarrierResult {
  if (/cf-chl|<title>\s*(?:Just a moment|Access Denied|Attention Required)/i.test(html)) {
    throw new ChallengeError(PROVIDER, 'Blue Sky Courier tracker requires verification');
  }
  if (!/<form method="post" action="\.\/mastertracking\.aspx\?AWB=/.test(html)) return invalid('Blue Sky Courier answered with another page');
  const asked = /<input type="hidden" name="hdfileld" id="hdfileld" value="([^"]*)"/.exec(html)?.[1];
  if (asked === undefined || normalizeTrackingNumber(asked) !== number) throw new IndeterminateError(PROVIDER, 'Blue Sky Courier answered for another docket');
  const details = /<div id="divDetails"[^>]*>([\s\S]*?)<\/form>/.exec(html)?.[1] ?? invalid('Blue Sky Courier returned a page without its details');
  const docket = span(html, 'txtConsignment1');
  if (docket === undefined) {
    if (textFromHtml(details, 200) === 'No Details found!') throw new NotFoundError(PROVIDER, 'Blue Sky Courier has no docket under this number');
    return invalid('Blue Sky Courier returned an unreadable page');
  }
  if (normalizeTrackingNumber(docket) !== number) throw new IndeterminateError(PROVIDER, 'Blue Sky Courier answered for another docket');

  const rows = [...details.matchAll(ROW)];
  if (rows.length > MAX_ROWS) return invalid('Blue Sky Courier returned too many rows');
  const events = rows.map((match) => eventOf(dayOf(match[1]!, match[2]!, match[3]!) ?? invalid('Blue Sky Courier returned an invalid row date'),
    textFromHtml(match[5], 200) || invalid('Blue Sky Courier returned an empty row')));
  // Every row the page shows must be read: a row in another layout is a changed page.
  if ((details.match(/<p>/g) ?? []).length !== rows.length) return invalid('Blue Sky Courier returned a row in another layout');
  // The booking heads the page as its date and the status it was booked with.
  const booked = BOOKED.exec(span(html, 'txtBookingDate') ?? '');
  const bookedDay = booked ? dayOf(booked[1]!, booked[2]!, booked[3]!) : null;
  const bookedStatus = span(html, 'txtStatus');
  if (bookedDay && bookedStatus && !events.some((event) => event.description === bookedStatus)) events.push(eventOf(bookedDay, bookedStatus));
  if (events.length === 0) return invalid('Blue Sky Courier returned a docket without rows');
  // The page lists rows newest first; a sort keeps that order for rows of one day.
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!));

  const latest = events[0]!;
  const stage = latest.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: latest.stage_source } : {}),
    ...(latest.provider_code ? { provider_code: latest.provider_code } : {}),
    last_status_text: latest.description ?? null,
    last_update: null,
    last_update_local: latest.local_time,
    expected_delivery: null,
    events,
  };
}
