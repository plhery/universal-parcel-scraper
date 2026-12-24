import { load } from '../../core/transport/html.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields, type NamedCourier } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { odmStage } from './status.js';

export const PROVIDER = 'ODM Express';
// The page is about ninety kilobytes of WordPress around the result.
export const ODM_MAX_BYTES = 1024 * 1024;

// A guide is a letter and its serial. Labels print seven digits; the tracker wants the
// serial padded to nine and answers a shorter one with a notice that digits are missing.
const GUIDE = /^([A-Z])(\d{5,9})$/;
// "7 may · 2:37 p. m.": a day, a month and a clock, without a year.
const CLOCK = /^(\d{1,2}) ([a-z]{3,4})\.? · (\d{1,2}):([0-5]\d) ([ap])\. ?m\.$/i;
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
// The delivery row writes its day in full: "CP ENTREGADA, 07/05/2025 RECIBIO:".
const FULL_DAY = /\b(\d{2})\/(\d{2})\/(\d{4})\b/;
const NOT_FOUND = /No encontramos movimientos para (\S+?)\.(?:\s|$)/;
const MAX_ROWS = 200;
const DAY_MS = 86_400_000;
// Rows a branch entered late may sit a little out of order; a longer step back is another year.
const DISORDER_MS = 31 * DAY_MS;
// A leap day can be up to four years away.
const YEARS = 4;
// Bot checks a firewall or CDN could put in place of the page.
const CHALLENGE = /<title>\s*(?:Just a moment|Attention Required|Access Denied)|_cf_chl_opt|cf-turnstile|g-recaptcha|hcaptcha/i;
// The internal references of the bus or route a row put the guide on: "[Guia: 21974]", "[Guia Paq.: 18427]".
const REFERENCE = /\[\s*Gu[ií]a(?:\s+Paq\.)?\s*:\s*\d+\s*\]\s*:?/gi;
// Where a row goes on to name a person: the employee who documented the guide, the
// courier on the round, and whoever took the delivery, after its day.
const PERSON = /\s+POR\s+USUARIO\b|,?\s*MENSAJERO\s*:|,?\s*(?:\d{2}\/\d{2}\/\d{4}\s+)?RECIBI[OÓ]\s*:/i;
const COURIER = /\bMENSAJERO\s*:\s*([\s\S]+)$/i;
const SIGNER = /\bRECIBI[OÓ]\s*:\s*([\s\S]+)$/i;
// "RECIBIDA EN : CEDIS LEON, GTO, ORIGEN : CEDIS VALLEJO": the centre that received it.
const RECEIVED = /^RECIBIDA EN\s*:\s*(.+?)\s*,?\s*(?:ORIGEN\s*:.*)?$/i;

/** The guide as the tracker takes it: a letter and its serial, padded to nine digits. */
export function normalizeOdmGuide(raw: string): string {
  const guide = GUIDE.exec(raw.length <= 64 ? normalizeTrackingNumber(raw) : '');
  if (!guide) throw new InvalidInputError(PROVIDER, 'ODM Express guides are a letter and five to nine digits');
  return `${guide[1]}${guide[2]!.padStart(9, '0')}`;
}

/** A row's wording without the route references it carries or the people it names. */
export function odmWording(observation: string): string {
  const text = observation.replace(REFERENCE, ' ');
  const person = PERSON.exec(text);
  return clean(person ? text.slice(0, person.index) : text, 300).replace(/^[\s:,]+/, '');
}

/** The person an observation names after `role`. */
function named(role: RegExp, observation: string): string {
  const name = clean(role.exec(observation.replace(REFERENCE, ' '))?.[1], 80).replace(/[\s:,.]+$/, '');
  return /\p{L}/u.test(name) && !name.includes('*') ? name : '';
}

interface Row { month: number; day: number; clock: string; year?: number; observation: string }

function readRow(when: string, observation: string): Row {
  const match = CLOCK.exec(when);
  const month = match ? MONTHS.indexOf(match[2]!.slice(0, 3).toLowerCase()) + 1 : 0;
  const hour = Number(match?.[3]);
  if (!match || !month || hour < 1 || hour > 12) throw new SchemaError(PROVIDER, 'ODM Express returned a row without a valid day and clock');
  const day = Number(match[1]);
  const full = FULL_DAY.exec(observation);
  const hours = (hour % 12) + (match[5]!.toLowerCase() === 'p' ? 12 : 0);
  return { month, day, clock: `${String(hours).padStart(2, '0')}:${match[4]}:00`, observation,
    ...(full && Number(full[1]) === day && Number(full[2]) === month ? { year: Number(full[3]) } : {}) };
}

const midnight = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** A row's day in the first of the years that has it and `fits`. */
function dayIn(row: Row, years: readonly number[], fits: (at: number) => boolean): string {
  for (const year of years) {
    const day = calendarDay(year, row.month, row.day);
    if (day && fits(midnight(day))) return day;
  }
  throw new SchemaError(PROVIDER, 'ODM Express returned a row without a valid day and clock');
}

/**
 * The rows' days, newest first. The page leaves the year out. A delivery row that writes its day
 * in full gives it, and the rows around it take the year that keeps the page's order. Without
 * one, the newest row takes the latest year that is not ahead of the read.
 */
function datedRows(rows: readonly Row[], now: number): string[] {
  const years = (from: number, step: 1 | -1) => Array.from({ length: YEARS + 1 }, (_, index) => new Date(from).getUTCFullYear() + step * index);
  const latest = (row: Row, limit: number) => dayIn(row, years(limit, -1), (at) => at <= limit);
  const earliest = (row: Row, limit: number) => dayIn(row, years(limit, 1), (at) => at >= limit);
  const stated = Math.max(0, rows.findIndex((row) => row.year !== undefined));
  const days: string[] = [];
  days[stated] = rows[stated]!.year === undefined ? latest(rows[stated]!, now + DAY_MS)
    : dayIn(rows[stated]!, [rows[stated]!.year], () => true);
  for (let index = stated + 1; index < rows.length; index += 1) days[index] = latest(rows[index]!, midnight(days[index - 1]!) + DISORDER_MS);
  for (let index = stated - 1; index >= 0; index -= 1) days[index] = earliest(rows[index]!, midnight(days[index + 1]!) - DISORDER_MS);
  return days;
}

/**
 * The page ODM's tracker at odmexpress.com.mx/rastreo renders for one guide: a card that names
 * the guide, and its movements, newest first, each with a heading, a day and clock and the
 * branch's observation. The heading groups the observations more coarsely than they read ("En
 * sucursal destino" for every centre on the way), so the observation is the scan. The clocks carry
 * no zone, and ODM runs branches on several of Mexico's, so each stays a wall clock.
 */
export function parseOdm(html: string, raw: string, now = Date.now()): CarrierResult {
  const guide = normalizeOdmGuide(raw);
  const $ = load(html);
  const cards = $('article.odm-track-shipment');
  if (!cards.length) {
    const notice = clean($('#odm-guia-error').text(), 400);
    const missing = NOT_FOUND.exec(notice)?.[1]?.toUpperCase();
    if (missing === guide) throw new NotFoundError(PROVIDER);
    if (notice) throw new IndeterminateError(PROVIDER, missing ? 'ODM Express answered for another guide' : 'ODM Express did not look the guide up');
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'ODM Express answered with a browser check');
    throw new SchemaError(PROVIDER, 'ODM Express did not return its tracking page');
  }
  const answered = clean(cards.first().find('.odm-track-status strong').first().text(), 80).replace(/^GUÍA\s+/i, '').toUpperCase();
  if (cards.length !== 1 || answered !== guide) throw new IndeterminateError(PROVIDER, 'ODM Express answered for another guide');
  const items = cards.find('ol.odm-track-events > li').toArray();
  if (!items.length) throw new SchemaError(PROVIDER, 'ODM Express returned an unrecognized history');
  if (items.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'ODM Express returned an oversized history');

  const rows = items.map((item) => readRow(clean($(item).children('p').text(), 60), clean($(item).children('small').text(), 500)));
  const days = datedRows(rows, now);
  const events: CarrierEvent[] = rows.map((row, index) => {
    const description = odmWording(row.observation);
    if (!description) throw new SchemaError(PROVIDER, 'ODM Express returned a row without its observation');
    const location = RECEIVED.exec(description)?.[1];
    const staged = odmStage(description);
    return {
      local_time: `${days[index]}T${row.clock}`,
      description,
      ...(location ? { location } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
  });
  const newest = events[0]!;
  const stage = newest.stage as Stage | undefined;
  const couriers = rows.map((row, index): NamedCourier | null => (events[index]!.stage === 'out_for_delivery' ? { name: named(COURIER, row.observation) } : null));
  const signer = stage === 'delivered' ? rows.map((row) => named(SIGNER, row.observation)).find(Boolean) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: newest.stage_source } : {}),
    last_status_text: newest.description,
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    ...(signer ? { signed_by: signer } : {}),
    ...courierFields(couriers),
    events,
  };
}
