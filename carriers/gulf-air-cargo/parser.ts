/**
 * CHAMP's shipment history page, ebooking.champ.aero/trace/trace.asp, as Gulf Air's site asks it. A summary row names
 * the waybill, then a table a part lists its history, newest first: a sentence with its status in bold, such as "33 pieces
 * at 775.0 kilos **departed** on flight GF130 on 04DEC from Bahrain, Bahrain to Delhi, India", and a day without a year.
 */
import { load } from '../../core/transport/html.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import type { CarrierResult } from '../../core/result/index.js';
import { calendarDay, countryTimeZone, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { waybillHistory, type WaybillMove } from '../biman-bangladesh/champHistory.js';
import { gulfStage } from './status.js';

export const PROVIDER = 'gulf-air-cargo';
const NAME = 'Gulf Air Cargo';
const MAX_ROWS = 1000;
const DAY_MS = 86_400_000;
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const LOAD = /^(\d{1,6}) pieces? at (\d{1,7}(?:\.\d{1,3})?) kilos? (.+)$/;
// "at 1106 hrs", "at 1558".
const CLOCK = /\bat ([01]\d|2[0-3])([0-5]\d)\b/;
// "from Doha, Qatar to Bahrain, Bahrain", "at Delhi, India", "at BAH".
const STATION = / (?:from|at) ([A-Z]{3}|[A-Z][^,\d]{1,60}, [A-Z][^,\d]{1,60}?)(?= to [A-Z]|$)/;

/** A Gulf Air air waybill as the page takes it, 072-12345675: the prefix may be left out, and the serial ends with its check digit. */
export function gulfWaybill(raw: string): string {
  const [, serial = ''] = /^(?:072)?(\d{8})$/.exec(typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]/g, '') : '') ?? [];
  if (!hasMod7CheckDigit(serial)) throw new InvalidInputError(PROVIDER, `Enter a ${NAME} air waybill: 072, then eight digits`);
  return `072-${serial}`;
}

/** The day of a "04DEC": the latest that is at most a week ahead, as goods are manifested for the next days' flights. */
function dayOf(value: string, readAt: number): string {
  const [, day = '', name = ''] = /^(\d{2})([A-Z]{3})$/.exec(value) ?? [];
  const month = MONTHS.indexOf(name) + 1, latest = new Date(readAt + 7 * DAY_MS).toISOString().slice(0, 10);
  for (let year = Number(latest.slice(0, 4)); month && year > Number(latest.slice(0, 4)) - 5; year -= 1) {
    const date = calendarDay(year, month, Number(day));
    if (date && date <= latest) return date;
  }
  throw new SchemaError(PROVIDER, `${NAME} returned an invalid tracking date`);
}

interface Row extends WaybillMove { status: string; weight: number; instant: number }

function readRow(status: string, description: string, day: string): Row {
  const [, count = '', weight = '', move = ''] = LOAD.exec(description) ?? [];
  if (!status || !count) throw new SchemaError(PROVIDER, `${NAME} returned an invalid tracking event`);
  const clock = CLOCK.exec(move), location = STATION.exec(move)?.[1] ?? '';
  const local = clock ? `${day}T${clock[1]}:${clock[2]}:00` : day;
  const zone = countryTimeZone(location.split(', ')[1]);
  const stage = gulfStage(status);
  return {
    status, weight: Number(weight), sequence: 0, instant: (clock && zone && isoTime(local, zone)?.timestamp) || Number.NaN,
    ...(stage ? { stage } : {}), ...(status.startsWith('departed') ? { kind: 'departure' as const } : {}), pieces: { whole: false, count: Number(count) },
    event: { local_time: local, description, ...(location ? { location } : {}), provider_code: status },
  };
}

/**
 * Puts a part's rows right, from its oldest. A flight's arrival comes with the flight's own day, so that one after
 * midnight stands before a scan the page lists it after: it happened on the next day. Goods received at a transfer
 * airport are already on their way.
 */
function settle(newestFirst: readonly Row[]): void {
  let latest = Number.NEGATIVE_INFINITY, departed = false;
  for (const row of [...newestFirst].reverse()) {
    if (row.status === 'received on flight' && row.instant < latest && row.instant + DAY_MS > latest) {
      row.instant += DAY_MS;
      row.event.local_time = new Date(Date.parse(`${row.event.local_time}Z`) + DAY_MS).toISOString().slice(0, 19);
    }
    if (row.instant > latest) latest = row.instant;
    if (row.stage === 'accepted' && departed) row.stage = 'in_transit';
    departed ||= row.kind === 'departure';
  }
}

/** Reads the page for one waybill, at `readAt`, which gives its days their year. */
export function parseGulfAir(html: string, waybill: string, readAt = Date.now()): CarrierResult {
  if (/class="g-recaptcha"/.test(html)) throw new ChallengeError(PROVIDER, `${NAME}'s tracker asks for a CAPTCHA`);
  const $ = load(html);
  const cells = (row: Parameters<typeof $>[0]) => $(row).children('td').toArray().map((cell) => clean($(cell).text(), 400));
  const shipments = $('table.summary tr').toArray().map(cells).filter((row) => row.length === 6);
  const titles = $('table.detailhdr').toArray().map((table) => clean($(table).find('td').first().text(), 120));
  if (!shipments.length || !titles.length) throw new SchemaError(PROVIDER, `${NAME} returned a page without a history`);
  if (!shipments.every(([number]) => number === waybill) || !titles.every((title) => title.endsWith(` of Shipment ${waybill}`))) {
    throw new IndeterminateError(PROVIDER, `${NAME} answered for another waybill`);
  }
  if (shipments.every((row) => row.includes(`Could not find AWB ${waybill}`))) throw new NotFoundError(PROVIDER, `${NAME} does not hold this waybill`);

  const parts = $('table.detail').toArray().map((table) => $(table).find('tr').toArray());
  if (parts.flat().length > MAX_ROWS) throw new SchemaError(PROVIDER, `${NAME} returned an invalid history`);
  const rows = parts.flatMap((part) => {
    const moves = part.flatMap((row) => {
      // A discrepancy ends with a heading for its reason, which is empty here.
      const [sentence = '', day = ''] = cells(row), description = sentence.replace(/ discrepancy:$/, ''), status = clean($(row).find('b').first().text(), 80).toLowerCase();
      // A booking has its flight's day, not its own, and each change of plan adds more of them.
      if (/^booking\b/.test(status)) return [];
      // "other info: …" notes no movement.
      return status || LOAD.test(description) ? [readRow(status, description, dayOf(day.slice(0, 5), readAt))] : [];
    });
    settle(moves);
    return moves;
  });
  if (!rows.length) throw new NoHistoryError(PROVIDER, `${NAME} has booked the waybill and not received it yet`, { reason: 'listed' });

  // Departures have a day without a clock, so the page's order counts within a day.
  const ordered = [...rows].sort((a, b) => b.event.local_time.slice(0, 10).localeCompare(a.event.local_time.slice(0, 10)));
  ordered.forEach((row, index) => { row.sequence = ordered.length - index; });
  const largest = rows.reduce((most, row) => (row.pieces!.count > most.pieces!.count ? row : most));
  return { ...waybillHistory(ordered, largest.pieces!.count), ...(largest.weight > 0 ? { weight_kg: largest.weight } : {}) };
}
