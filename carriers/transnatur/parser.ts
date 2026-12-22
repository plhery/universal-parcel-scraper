import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { Element } from 'domhandler';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { transnaturStage } from './status.js';

export const PROVIDER = 'TransNatur';
// The tracker takes the number in its path; no public page shows its layout, so any run of letters and digits is asked.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const HEADER = /^Shipment\s+(\S+)$/i;
const NOT_FOUND = /^Invalid reference\.?$/i;
const DATE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const CLOCK = /^\d{2}:\d{2}$/;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** A number for TransNatur's tracker, in capitals; anything else is not one it could look up. */
export function normalizeTransnaturNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'TransNatur numbers are 6 to 30 letters and digits');
  return number;
}

/** The shipment the page's header names, `Shipment` and the number it was opened for, or '' without one. */
function shipmentHeader($: CheerioAPI): string {
  const headers = $('p').get().map((p) => HEADER.exec(clean($(p).text(), 200))?.[1]).filter((header) => header !== undefined);
  if (headers.length > 1) throw new SchemaError(PROVIDER, 'TransNatur returned more than one shipment');
  return headers[0]?.toUpperCase() ?? '';
}

/** The alerts the page shows in place of the history. */
const alerts = ($: CheerioAPI) => $('.rz-alert .rz-alert-content').map((_, alert) => clean($(alert).text(), 300)).get();

/** The history grid's rows, without the line it shows while it loads or when it has none. */
function historyRows($: CheerioAPI): { grid: Cheerio<Element>; rows: Element[] } | null {
  const grids = $('.rz-data-grid');
  if (grids.length > 1) throw new SchemaError(PROVIDER, 'TransNatur returned more than one history');
  return grids.length ? { grid: grids.first(), rows: grids.find('tbody > tr.rz-data-row').get() } : null;
}

/**
 * What the page rendered so far shows: the shipment's steps, the alert for a
 * number the tracker does not know, another alert, a history it finished
 * loading without a row, or nothing yet. The grid shows its loading state,
 * with an empty line, while the server looks the number up.
 */
export function transnaturPageState(html: string): 'shipment' | 'not_found' | 'alert' | 'empty' | 'pending' {
  const $ = load(html);
  const shown = alerts($);
  if (shown.some((text) => NOT_FOUND.test(text))) return 'not_found';
  if (shown.length) return 'alert';
  const history = historyRows($);
  if (history?.rows.length) return 'shipment';
  const loaded = history && !history.grid.find('.rz-datatable-loading').length
    && clean(history.grid.find('.rz-datatable-emptymessage').text(), 200) !== '';
  return loaded ? 'empty' : 'pending';
}

/** A step's wall clock, from the grid's `dd/MM/yyyy` day and `HH:mm` time. The page names no zone. */
function wallClock(date: string, time: string): string {
  const day = DATE.exec(date);
  const local = day && CLOCK.test(time) ? `${day[3]}-${day[2]}-${day[1]}T${time}:00` : '';
  // Parsing in UTC checks the calendar digits only; the wall clock keeps no offset.
  if (!local || DateTime.fromISO(local, { zone: 'UTC' }).toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'TransNatur returned an invalid step time');
  }
  return local;
}

/** One row: the step's wording beside its icons, then its day, time, country and town. */
function step($: CheerioAPI, row: Element): CarrierEvent & { local_time: string } {
  const cells = $(row).children('td');
  if (cells.length !== 2) throw new SchemaError(PROVIDER, 'TransNatur returned a changed history row');
  const description = clean(cells.eq(0).find('p').text(), 200);
  if (!description) throw new SchemaError(PROVIDER, 'TransNatur returned a step without wording');
  const texts = cells.eq(1).find('p').map((_, p) => clean($(p).text(), 200)).get();
  const local = wallClock(texts[0] ?? '', texts[1] ?? '');
  const country = clean(cells.eq(1).find('p.custom-hide-xs').text(), 80);
  const town = clean(cells.eq(1).find('p.custom-hide-sm').text(), 120);
  const location = [town, country].filter(Boolean).join(', ');
  const staged = transnaturStage(description);
  return { local_time: local, description, ...(location ? { location } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
}

/**
 * The page TransNatur's tracker renders for one number, as HTML: a header
 * naming the shipment over a grid of its steps, oldest first, each with a day,
 * a wall clock to the minute and, for most, a country and a town. A number the
 * tracker does not know gets an `Invalid reference` alert in place of the grid.
 */
export function parseTransnatur(html: string, raw: string): CarrierResult {
  const number = normalizeTransnaturNumber(raw);
  const $ = load(html);
  const shipment = shipmentHeader($);
  if (!shipment) throw new SchemaError(PROVIDER, 'TransNatur returned a page without its shipment');
  if (shipment !== number) throw new IndeterminateError(PROVIDER, 'TransNatur answered for another shipment');
  const shown = alerts($);
  if (shown.some((text) => NOT_FOUND.test(text))) throw new NotFoundError(PROVIDER);
  if (shown.length) throw new IndeterminateError(PROVIDER, 'TransNatur’s tracker showed an alert in place of the shipment');
  const history = historyRows($);
  if (!history) throw new SchemaError(PROVIDER, 'TransNatur returned a page without its history');
  if (history.rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'TransNatur returned an oversized history');

  const seen = new Set<string>();
  const events: (CarrierEvent & { local_time: string })[] = [];
  for (const row of history.rows) {
    const event = step($, row);
    const key = JSON.stringify([event.local_time, event.description, event.location ?? null]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER);
  // Newest first; steps of one minute keep the page's order, turned round.
  const newestFirst = events.reverse().sort((left, right) => right.local_time.localeCompare(left.local_time));
  const newest = newestFirst[0]!;
  const current = newestFirst.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  // The grid pages a long history, oldest first, so a pager hides the newest steps.
  const paged = history.grid.find('.rz-pager, .rz-paginator').length > 0;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    events: newestFirst.slice(0, MAX_EVENTS),
    ...(paged || newestFirst.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
