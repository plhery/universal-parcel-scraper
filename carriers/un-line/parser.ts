/**
 * Un-line's tracker, `tech_Track.asp` on www.un-line.com, which answers an HTML page: a "Shipment Summary" table
 * with the number asked (`Shipment Number:`) and its current status, then a table of scans, newest first, each a
 * place (`Location`), a wall clock to the minute (`Date + Time`), the activity and a `Track Number` column. A number
 * the tracker does not hold gets the same summary with an empty status and, in place of the scans, one row: "Invalid
 * number / data not currently available". The page carries an older copy of the summary in an HTML comment, which
 * is left out before reading.
 */
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { textFromHtml } from '../../core/transport/index.js';
import { statusMap, unLineStage } from './status.js';

export const PROVIDER = 'Un-line';
export const CARRIER = 'un-line';
// A page for one number is about 20 kilobytes.
export const UN_LINE_MAX_BYTES = 512 * 1024;
// The tracker's numbers are digits (eight in the one public sample); it is asked for any 6 to 30 letters and digits with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?::(\d{2}))?$/;
const NOT_FOUND = /invalid\s+number|data\s+not\s+currently\s+available/i;
const MAX_ROWS = 300;

/** A number Un-line's tracker can be asked for, upper case and without spaces or hyphens. */
export function normalizeUnLineNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Un-line numbers are 6 to 30 letters and digits');
  return number;
}

/** A scan's wall clock, to the minute or the second as the page gives it. The page writes no zone. */
function wallClock(value: string): string {
  const match = CLOCK.exec(value);
  const local = match ? `${match[1]}T${match[2]}${match[3] ? `:${match[3]}` : ''}` : '';
  const format = match?.[3] ? "yyyy-MM-dd'T'HH:mm:ss" : "yyyy-MM-dd'T'HH:mm";
  // Parsing in UTC checks the calendar digits only; Luxon rolls 24:00 over, so only a clock that reads back unchanged is kept.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat(format) !== local) throw new SchemaError(PROVIDER, 'Un-line returned an invalid scan time');
  return local;
}

/** The text of the cell after a summary label, such as `Shipment Number:`. */
function summary(page: string, label: string): string | null {
  const match = new RegExp(`>\\s*${label}\\s*</td>\\s*<td[^>]*>([\\s\\S]*?)</td>`, 'i').exec(page);
  return match ? textFromHtml(match[1], 200) : null;
}

function stageOf(activity: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const mapped = unLineStage(activity);
  if (mapped) return { stage: mapped, stage_source: 'carrier_map' };
  const worded = classifyWording(activity, 'in_transit');
  return worded.source === 'none' ? {} : { stage: worded.stage, stage_source: worded.source };
}

/** The tracker's page for one number: its scans newest first, each on the wall clock the page prints. */
export function parseUnLinePage(html: string, raw: string): CarrierResult {
  const number = normalizeUnLineNumber(raw);
  const page = html.replace(/<!--[\s\S]*?-->/g, '');
  const shipment = summary(page, 'Shipment Number:');
  if (shipment === null) throw new SchemaError(PROVIDER, 'Un-line returned a page without its shipment summary');
  if (normalizeTrackingNumber(shipment) !== number) throw new IndeterminateError(PROVIDER, 'Un-line did not answer with the number asked');
  const header = /<strong>\s*Activity\s*<\/strong>/i.exec(page);
  if (!header) throw new SchemaError(PROVIDER, 'Un-line returned a page without its scan table');
  const end = page.indexOf('</table>', header.index);
  const table = page.slice(header.index, end < 0 ? undefined : end);
  const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
    .map((row) => [...row[1]!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => textFromHtml(cell[1], 300)));
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Un-line returned too many scans');
  if (rows.some((cells) => cells.length === 1 && NOT_FOUND.test(cells[0]!))) throw new NotFoundError(PROVIDER, 'Un-line has no shipment under this number');

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const cells of rows) {
    if (cells.length < 3 || cells.length > 4) throw new SchemaError(PROVIDER, 'Un-line returned an invalid scan row');
    const [location, clock, activity] = cells as [string, string, string];
    if (!activity) continue;
    const local = wallClock(clock);
    const key = JSON.stringify([local, activity, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ local_time: local, description: activity, ...(location ? { location } : {}), ...stageOf(activity) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, 'Un-line lists the shipment without scans', { reason: 'listed' });
  // Newest first; scans on the same clock keep the page's order, newest first.
  const ordered = events.map((event, index) => ({ event, index }))
    .sort((left, right) => right.event.local_time!.localeCompare(left.event.local_time!) || left.index - right.index)
    .map(({ event }) => event);
  const lead = leadingScan(ordered, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const latest = ordered[0]!;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events: ordered,
  };
}
