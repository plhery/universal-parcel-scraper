import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isoTime } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/text.js';
import { homeCourierStage, statusMap } from './status.js';

export const PROVIDER = 'Home Courier';
export const CARRIER = 'homecourier';
// The tracking page is about 13 kB.
export const HOME_COURIER_MAX_BYTES = 512 * 1024;
// Thirteen digits on the public samples; the form takes any waybill.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
// "2026-04-09 06:28:58": a wall clock without a zone.
const CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|challenge-platform|<title>\s*Attention Required/i;
const MAX_ROWS = 300;
// The page's answer for a waybill it does not know: "this number does not exist".
const NOT_FOUND = '此单号不存在';
// The row that names the province and city the parcel goes to.
const DESTINATION = '目的地';
// The search box, which the page fills with the number it answers for.
const ECHO = /<input\b[^>]*\bid="tnum"[^>]*\bvalue="([^"]{0,64})"/u;
const TABLE = /<table class="table table-bordered">([\s\S]{0,200000}?)<\/table>/u;
const ROW = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gu;
const CELL = /<td\b[^>]*>([\s\S]*?)<\/td>/gu;
// A Chinese province, region or city, which the line's destinations are.
const CHINESE_PLACE = /^[一-鿿]{2,20}(?:省|市|自治区|特别行政区)/u;

/** A waybill on Home Courier's tracker, without spaces or hyphens. */
export function normalizeHomeCourierNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Home Courier waybills are 6 to 30 letters and digits');
  return number;
}

interface Read {
  readonly local: string;
  readonly tie: number;
  readonly event: CarrierEvent & { local_time: string };
}

/**
 * Home Courier's history for one waybill, newest first: the tracking page `/tracking/?tnum=`, whose table gives the
 * destination province and city, then a wall clock without a zone and a status per row, oldest first. The rows
 * keep their wall clock alone. The page fills its search box with the number it answers for and says
 * `此单号不存在` for a waybill it does not know; it answers the whole number only, not a part of it or a longer one.
 */
export function parseHomeCourier(html: string, raw: string): CarrierResult {
  const number = normalizeHomeCourierNumber(raw);
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const echo = ECHO.exec(html)?.[1];
  const table = TABLE.exec(html)?.[1];
  if (echo === undefined || table === undefined) throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its tracking table`);
  // The page answers for the number in its box; another number there is not this waybill's answer.
  if (normalizeTrackingNumber(echo) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const rows = [...table.matchAll(ROW)].map((row) => [...row[1]!.matchAll(CELL)].map((cell) => textFromHtml(cell[1], 300)));
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  if (rows.length === 1 && rows[0]!.length === 1 && rows[0]![0] === NOT_FOUND) {
    throw new NotFoundError(PROVIDER, `${PROVIDER} has no waybill under this number`);
  }
  let destination = '';
  const seen = new Set<string>();
  const read: Read[] = [];
  for (const [index, cells] of rows.entries()) {
    if (cells.length !== 2) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const [first, second] = cells as [string, string];
    if (first === DESTINATION) {
      destination = second;
      continue;
    }
    const clock = CLOCK.exec(first);
    const local = clock ? `${clock[1]}T${clock[2]}` : '';
    // Read in UTC only to check the calendar digits: a clock that does not read back unchanged is not one.
    const checked = local ? isoTime(local, 'UTC') : null;
    if (!checked || checked.iso.slice(0, 19) !== local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    if (!second) continue;
    const key = JSON.stringify([local, second]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = homeCourierStage(second);
    read.push({ local, tie: index, event: {
      local_time: local, description: second, ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  }
  if (!read.length) throw new NoHistoryError(PROVIDER);
  // The rows run oldest first; equal clocks keep the later row first.
  const events = read.sort((left, right) => right.local.localeCompare(left.local) || right.tie - left.tie).map((entry) => entry.event);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time,
    expected_delivery: null,
    ...(CHINESE_PLACE.test(destination) ? { destination_country: 'CN' } : {}),
    events,
  };
}
