/**
 * Hrvatska pošta Mostar's tracking page, www.post.ba/servisi/pracenje-posiljke. Its form sends the number as
 * `tntnumber` to the same page, which the server answers with the number back in the form's input and either a table
 * of the item's rows, oldest first (`RBR`, `Vrijeme`, `Mjesto`, `Opis događaja`: row number, time, office and event),
 * or the notice "Nema podataka za uneseni prijemni broj pošiljke <number>, …" ("no data for the item number entered").
 * The row numbers and the offices' postcodes are not read.
 */
import { load } from '../../core/transport/html.js';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Hrvatska pošta Mostar';
// The pages are about 30 kB; a long history adds a few hundred bytes a row.
export const HP_MOSTAR_MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
const HEADINGS = ['RBR', 'Vrijeme', 'Mjesto', 'Opis događaja'];
// "09.09.2026 15:21:20": day, month, year and a 24-hour clock.
const CLOCK = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2}):(\d{2})$/;
// The notice for a number the tracker holds nothing for, which names the number.
const NO_DATA = /^Nema podataka za uneseni prijemni broj pošiljke ([A-Z0-9]{1,40}),/;
// An office's postcode after its name, with the operator's mark on another post's office: "Trn (78252)",
// "PC MOSTAR BHP (88200 BHP)".
const POSTCODE = /\s*\(\d{5}(?:\s+[A-Z]{2,4})?\)$/;
// A firewall's, CDN's or bot check's page in place of the tracker's, which can come back with HTTP 200.
const BLOCKED = /<title>\s*(?:Request Rejected|Access Denied|Attention Required|Just a moment|Web Page Blocked|Bot Verification)|requested URL was rejected|_cf_chl_opt|cf-turnstile|g-recaptcha/i;
// The page's event names, with the stage each gives (statuses.json). Others take the shared wording rules.
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
const STATUS_MAP: CarrierStatusMap = { stage: (_code, wording) => STAGES.get(wording), gaps: [] };

/** Whether a page is a firewall's or bot check's in place of the tracker's. */
export const isBlockedPage = (html: string) => BLOCKED.test(html.slice(0, 64_000));

/** A UPU S10 item number with a valid check digit, as the page's example; any post's. */
export function normalizeHpMostarNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!isValidS10TrackingNumber(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} tracks UPU S10 item numbers`);
  return number;
}

/** A row's wall clock, calendar-checked. The page writes no zone. */
function wallClock(text: string): string {
  const match = CLOCK.exec(text);
  const day = match ? calendarDay(Number(match[3]), Number(match[2]), Number(match[1])) : null;
  if (!match || !day || Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return `${day}T${match[4]}:${match[5]}:${match[6]}`;
}

/** The page's answer for one number: the item's rows newest first, on their wall clocks. */
export function parseHpMostarPage(html: string, raw: string): CarrierResult {
  const number = normalizeHpMostarNumber(raw);
  const $ = load(html);
  const input = $('input#track-and-trace-input[name="tntnumber"]');
  if (input.length !== 1) {
    if (isBlockedPage(html)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its tracking form`);
  }
  // The page writes the number it answered for back into the form.
  if ((input.attr('value') ?? '').trim().toUpperCase() !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const tables = $('table');
  if (!tables.length) {
    const notices = $('.text-danger').map((_, node) => clean($(node).text(), 300)).get().filter(Boolean);
    const named = notices.map((notice) => NO_DATA.exec(notice)?.[1]).find(Boolean);
    if (named === number) throw new NotFoundError(PROVIDER, `${PROVIDER} has no item under this number`);
    if (named || notices.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned neither rows nor its notice`);
  }
  if (tables.length !== 1) throw new SchemaError(PROVIDER, `${PROVIDER} returned several tables`);
  const headings = tables.find('thead th').map((_, cell) => clean($(cell).text(), 40)).get();
  if (JSON.stringify(headings) !== JSON.stringify(HEADINGS)) throw new SchemaError(PROVIDER, `${PROVIDER} changed its row columns`);
  const rows = tables.find('tbody > tr').toArray();
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  for (const row of rows) {
    const cells = $(row).children('td').map((_, cell) => clean($(cell).text(), 300)).get();
    if (cells.length !== HEADINGS.length || !/^\d{1,4}$/.test(cells[0]!)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    const description = cells[3]!;
    if (!description) throw new SchemaError(PROVIDER, `${PROVIDER} returned a row without an event`);
    const local = wallClock(cells[1]!);
    const location = cells[2]!.replace(POSTCODE, '').trim();
    const key = JSON.stringify([local, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = STAGES.get(normalizeStatusWording(description));
    const worded = mapped ? undefined : classifyWording(description, 'in_transit');
    const staged = mapped ? { stage: mapped, stage_source: 'carrier_map' }
      : worded!.source !== 'none' ? { stage: worded!.stage, stage_source: worded!.source } : {};
    kept.push({ index: kept.length, event: { local_time: local, description, ...(location ? { location } : {}), ...staged } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first; rows of one second keep the page's order, the later row the newer.
  kept.sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || b.index - a.index);
  const events = kept.map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    events,
  };
}
