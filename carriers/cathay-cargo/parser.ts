/**
 * The shipment page of Cathay Cargo Terminal, the airline's own terminal at Hong Kong airport,
 * www.cathaycargoterminal.com/en-us/Shipment-Tracking. It names the waybill and its airports, then has a section a
 * milestone, headed "Departure Flight (DEP)": the flight, its planned and actual clocks in Hong Kong, the pieces and the weight.
 */
import { load } from '../../core/transport/html.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import { hasMod7CheckDigit } from '../../core/detection/numericChecksums.js';
import type { CarrierResult } from '../../core/result/index.js';
import { timeZoneCountry } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { airportTimeZone } from '../../places/index.js';
import { joinParts, stationClock, waybillHistory, type WaybillMove } from '../biman-bangladesh/champHistory.js';
import { cathayStage } from './status.js';

export const PROVIDER = 'cathay-cargo';
const NAME = 'Cathay Cargo';
const MAX_ROWS = 300;
// "27 OCT 2026  20:15 (STD)"; a planned clock is marked STD, STA, ETD or ETA, an actual one ATD, ATA or nothing.
const CLOCK = /\b(\d{2}) ([A-Z]{3}) (\d{4}) ([0-2]\d:[0-5]\d)(?: \(([A-Z]{3})\))?/;
const DAY = /\b\d{2} [A-Z]{3} \d{4}\b/;
const PLANNED = /^[SE]T/;

/** A Cathay Pacific air waybill as the terminal writes it, 160-12345675: the prefix may be left out, and the serial ends with its check digit. */
export function cathayWaybill(raw: string): string {
  const [, serial = ''] = /^(?:160)?(\d{8})$/.exec(typeof raw === 'string' && raw.length <= 40 ? raw.replace(/[\s-]/g, '') : '') ?? [];
  if (!hasMod7CheckDigit(serial)) throw new InvalidInputError(PROVIDER, `Enter a ${NAME} air waybill: 160, then eight digits`);
  return `160-${serial}`;
}

/** Reads the terminal's page for one waybill. */
export function parseCathay(html: string, waybill: string): CarrierResult {
  // The flight, its day and its clock stand side by side, each in an element.
  const $ = load(html.replace(/<\/(?:strong|span)>/g, '$& '));
  const result = $('.awbResult'), numbers = result.find('h1').toArray().map((heading) => clean($(heading).text(), 40));
  if (!numbers.length) throw new SchemaError(PROVIDER, `${NAME} returned a page without a result`);
  if (!numbers.every((number) => number === waybill)) throw new IndeterminateError(PROVIDER, `${NAME} answered for another waybill`);
  const cells = (row: Parameters<typeof $>[0]) => $(row).children('td').toArray().map((cell) => clean($(cell).text().replace(/\s+/g, ' '), 200));
  const summary = result.find('table.table2').first();
  if (clean(summary.find('th').first().text(), 40) === 'Reject Reason') {
    const reason = cells(summary.find('tr').get(1))[0];
    if (reason !== `AWB ${waybill.replace('-', '')} is not found.`) throw new IndeterminateError(PROVIDER, `${NAME} turned the waybill away`);
    // The terminal holds what passes through Hong Kong, not every waybill of the airline.
    throw new NoHistoryError(PROVIDER, `${NAME}'s terminal does not hold this waybill`, { reason: 'portal_not_found' });
  }

  const loads: { pieces: number; weight: number }[] = [];
  const moves = result.find('h3').toArray().flatMap((heading): WaybillMove[] => {
    const [, title = '', code = ''] = /^(.{3,60}) \(([A-Z]{3})\)$/.exec(clean($(heading).text(), 80)) ?? [];
    const rows = $(heading).closest('table').find('tr').toArray();
    if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${NAME} returned an invalid history`);
    let flight = '', load = { pieces: 0, weight: 0 };
    return code ? rows.flatMap((row): WaybillMove[] => {
      const [when = '', pieces = '', weight = '', receipt = when] = cells(row);
      if (!DAY.test(when)) return [];
      flight = clean($(row).find('strong').first().text(), 10) || flight;
      // The row of the actual clock leaves the pieces and the weight to the planned one's, above it.
      if (/^\d{1,6}$/.test(pieces)) loads.push(load = { pieces: Number(pieces), weight: Number(weight) || 0 });
      // Goods off a flight have the flight's day first and their receipt in a column of its own, empty until then.
      const found = CLOCK.exec(code === 'RCF' ? receipt : when);
      if (!found || PLANNED.test(found[5] ?? '')) return [];
      found[2] = found[2]![0] + found[2]!.slice(1).toLowerCase();
      const local = stationClock(found), stage = cathayStage(code);
      if (!local) throw new SchemaError(PROVIDER, `${NAME} returned an invalid tracking date`);
      return [{
        sequence: 0, ...(stage ? { stage } : {}), ...(load.pieces ? { pieces: { whole: false, count: load.pieces } } : {}),
        event: { local_time: local, description: flight ? `${title} ${flight}` : title, location: 'HKG', provider_code: code },
      }];
    }) : [];
  });
  if (!loads.length) throw new SchemaError(PROVIDER, `${NAME} returned a waybill without milestones`);
  if (!moves.length) throw new NoHistoryError(PROVIDER, `${NAME} lists the waybill and has not received it yet`, { reason: 'listed' });

  const ordered = joinParts(moves).sort((a, b) => a.event.local_time.localeCompare(b.event.local_time)).map((move, sequence) => ({ ...move, sequence }));
  const largest = loads.reduce((most, item) => (item.pieces > most.pieces ? item : most));
  const bound = summary.find('th').toArray().findIndex((head) => clean($(head).text(), 40) === 'Destination');
  const country = timeZoneCountry(airportTimeZone(cells(summary.find('tr').get(1))[bound] ?? '') ?? '');
  // The airports at the other end of the waybill report to the airline, not to the terminal.
  return { ...waybillHistory(ordered, largest.pieces), ...(largest.weight ? { weight_kg: largest.weight } : {}),
    ...(country ? { destination_country: country } : {}), history_truncated: true };
}
