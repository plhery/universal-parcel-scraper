/**
 * SkyNet France's tracking page, `www.skynetfrance.fr/tracking.php?par_awb=…`, draws a waybill's rows
 * on the server, newest first, in a table under its tracking panel: a day (DD/MM/YYYY), a clock
 * (HH:MM), the status in French and again in English, a station and a free-text note. It does not
 * echo the number asked; it answers only a whole waybill, in any case. For a number it does not
 * know, the panel has no table and no notice.
 *
 * The reader keeps each row's clock, its French status and its station. The note column carries a
 * driver's login, a scan count or a signing remark, so it is left out.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { textFromHtml } from '../../core/transport/text.js';
import { skynetFrStage, statusMap } from './status.js';

export const PROVIDER = 'SkyNet France';
export const SKYNET_FR_MAX_BYTES = 512 * 1024;
const MAX_ROWS = 300;
// FR, nine digits and HD on the public sample; the form takes any waybill.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,30}$/;
const PANEL = /<div\b[^>]*id="wrap-pannel-tracking"/i;
const TABLE = /<table\b[^>]*class="table table-striped"[^>]*>([\s\S]*?)<\/table>/i;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha/i;
const ROW = /<tr>\s*<td>([^<]{0,20})<\/td>\s*<td>([^<]{0,10})<\/td>\s*<td\b[^>]*class="label-statuts-tracking"[^>]*>([\s\S]{0,600}?)<\/td>\s*<td>([^<]{0,80})<\/td>\s*<td>[\s\S]{0,400}?<\/td>\s*<\/tr>/gi;
const STATUS = /<span\b[^>]*class="label-statuts"[^>]*>([\s\S]{0,200}?)<\/span>(?:\s*\/\s*<i\b[^>]*class="label-statuts"[^>]*>([\s\S]{0,200}?)<\/i>)?/i;
const DAY = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** A SkyNet France waybill, without spaces or hyphens. */
export function normalizeSkynetFrNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are 6 to 30 letters and digits`);
  return number;
}

/** The waybill's rows, newest first. */
export function parseSkynetFrPage(html: string, raw: string): CarrierResult {
  normalizeSkynetFrNumber(raw);
  if (!PANEL.test(html)) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its tracking panel`);
  }
  const table = TABLE.exec(html)?.[1];
  // The panel without a table is the page's answer for a waybill it does not hold.
  if (table === undefined) throw new NotFoundError(PROVIDER);

  const rows = [...table.matchAll(ROW)];
  if (!rows.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned a table without rows`);
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many rows`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const [, day, clock, cell, station] of rows) {
    const parts = DAY.exec(day!.trim());
    const date = parts && calendarDay(+parts[3]!, +parts[2]!, +parts[1]!);
    if (!date || !CLOCK.test(clock!.trim())) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const status = STATUS.exec(cell!);
    const french = status ? textFromHtml(status[1]!, 200) : '';
    const english = status?.[2] ? textFromHtml(status[2], 200) : '';
    const description = french || english;
    if (!description) throw new SchemaError(PROVIDER, `${PROVIDER} returned a row without a status`);
    const location = textFromHtml(station!, 80);
    const staged = skynetFrStage(description, english);
    const event: CarrierEvent = { local_time: `${date}T${clock!.trim()}:00`, description, provider_code: description,
      ...(location ? { location } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    const key = JSON.stringify(event);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }

  // The rows come newest first; rows on one clock keep their order.
  const position = new Map(events.map((event, index) => [event, index]));
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!) || position.get(a)! - position.get(b)!);
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    provider_code: latest.provider_code!,
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
