import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { forexCargoAuStage } from './status.js';

export const PROVIDER = 'forex-cargo-au';
// The page's props for one box are about two kilobytes; the page itself about sixty-five.
export const FOREX_CARGO_AU_MAX_BYTES = 512 * 1024;
/** The flash the tracker answers with when it holds no box under the reference, or cannot read it. */
export const UNKNOWN_REFERENCE = 'Please enter a valid reference number.';

const PREFIX = 'AUS';
const NUMBER = /^(?:AUS)?[\s-]?(\d{6,8})$/i;
const MAX_ROWS = 200;
// "Oct 06, 2020" and "10:52AM", the office's wall clock.
const DATE = /^([A-Za-z]{3}) (\d{1,2}), (\d{4})$/;
const TIME = /^(\d{1,2}):(\d{2}) ?([AP]M)$/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** A reference as the box's invoice names it: AUS and six to eight digits, the prefix optional. */
export function normalizeForexCargoAuNumber(raw: string): string {
  const [, digits] = NUMBER.exec(typeof raw === 'string' && raw.length <= 40 ? raw.trim() : '') ?? [];
  if (!digits) throw new InvalidInputError(PROVIDER, 'Enter a Forex Cargo Australia reference: AUS and six digits');
  return PREFIX + digits;
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, `Forex Cargo Australia ${message}`); };

function text(value: unknown, max: number): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? clean(value, max) : invalid('returned an invalid field');
}

/** The row's date and time joined as a wall clock, or undefined when either is unreadable. */
export function wallClock(date: string, time: string): string | undefined {
  const [, month, day, year] = DATE.exec(date) ?? [];
  const [, hour, minute, half] = TIME.exec(time) ?? [];
  const index = MONTHS.indexOf(month?.toLowerCase() ?? '');
  if (!day || !hour || index < 0) return undefined;
  const h = Number(hour), d = Number(day);
  if (h < 1 || h > 12 || Number(minute) > 59 || d < 1 || new Date(Date.UTC(Number(year), index, d)).getUTCDate() !== d) return undefined;
  const hours = (h % 12) + (half!.toUpperCase() === 'PM' ? 12 : 0);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${year}-${pad(index + 1)}-${pad(d)}T${pad(hours)}:${minute}`;
}

type Row = { event: CarrierEvent & { local_time: string; description: string }; index: number };

/**
 * Reads the props of the tracking page the tracker redirects to after a search. A box comes as
 * `boxDetails`: its invoice reference, latest status and history rows, each with a date, a time on
 * the office's clock and a status. The tracker answers a reference it holds no box under with a flash
 * error and no box. The sender's and recipient's places stay behind.
 */
export function parseForexCargoAu(page: unknown, number: string): CarrierResult {
  if (!isRecord(page) || page.component !== 'box-tracking' || !isRecord(page.props)) return invalid('returned an unreadable page');
  const { boxDetails: box, flash } = page.props;
  if (box === null || box === undefined) {
    const error = isRecord(flash) ? text(flash.error, 200) : '';
    if (error === UNKNOWN_REFERENCE) throw new NotFoundError(PROVIDER, 'Forex Cargo Australia has no box under this reference');
    throw new IndeterminateError(PROVIDER, error ? 'Forex Cargo Australia refused the search' : 'Forex Cargo Australia answered without a box');
  }
  if (!isRecord(box)) return invalid('returned an invalid box');
  const reference = text(box.invoiceNumber, 40).toUpperCase();
  if (!reference) return invalid('returned a box without its reference');
  if (reference !== number) throw new IndeterminateError(PROVIDER, 'Forex Cargo Australia answered for another reference');
  const history = box.history;
  if (history !== null && history !== undefined && (!Array.isArray(history) || history.length > MAX_ROWS)) return invalid('returned an invalid history');

  const seen = new Set<string>();
  const rows: Row[] = [];
  for (const [index, value] of ((history ?? []) as unknown[]).entries()) {
    if (!isRecord(value)) return invalid('returned an invalid history row');
    const description = text(value.status, 300);
    const local = wallClock(text(value.date, 40), text(value.time, 20));
    if (!description || !local) return invalid('returned an invalid history row');
    const key = `${local}|${description}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const stage = forexCargoAuStage(description);
    rows.push({ index, event: { local_time: local, description,
      ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) } });
  }
  // Newest first by wall clock; rows on the same minute keep the tracker's order, the later listed first.
  rows.sort((a, b) => b.event.local_time.localeCompare(a.event.local_time) || b.index - a.index);
  const status = text(box.status, 300);
  if (rows.length === 0) {
    if (status) throw new NoHistoryError(PROVIDER, 'Forex Cargo Australia lists the box without history', { reason: 'listed' });
    return invalid('returned a box without a status or history');
  }
  const current = rows.find((row) => row.event.stage)?.event;
  const stage = current?.stage as Parameters<typeof languageStageStatus>[0] | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source! } : {}),
    last_status_text: status || rows[0]!.event.description,
    last_update: null,
    last_update_local: rows[0]!.event.local_time,
    expected_delivery: null,
    events: rows.map((row) => row.event),
  };
}
