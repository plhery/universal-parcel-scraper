/**
 * Pošte Srpske's English tracking page, www.postesrpske.com/track/tracktraceEN.php. Its form posts the
 * number as `prbr`, and the server answers with the number in the heading and either a table of the item's
 * rows, oldest first (date and time, status, location and operator, additional data), or notices that
 * neither the international service nor the domestic records hold anything. A row is `domestic`, from the
 * Bosnian posts' shared records, on the posts' wall clock, or `gtt`, from the UPU's global track and
 * trace, with the offset it states. The office's operator is marked after its name: `PS` for Pošte
 * Srpske, `BH` for BH Pošta.
 */
import { load } from '../../core/transport/html.js';
import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { calendarDay, explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Pošte Srpske';
// The pages are a few kB; a long history adds about half a kilobyte a row.
export const POSTE_SRPSKE_MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
const HEADINGS = ['Date and Time', 'Shipment Status', 'Location / Operator', 'Additional Data'];
// "09.12.2026.": day, month and year, each followed by a point.
const DATE = /^(\d{2})\.(\d{2})\.(\d{4})\.$/;
// "08:36:20", or "18:36:00 UTC+01:00" on a row from the international service.
const CLOCK = /^(\d{2}):(\d{2}):(\d{2})(?: UTC([+-]\d{2}:\d{2}))?$/;
const NO_INTERNATIONAL = 'The international service currently has no data for this shipment.';
const NO_EVENTS = 'There are currently no events available for display.';
// An office's postcode, before its name on a domestic row and after it on an international one.
const POSTCODE = /^(\d{5})\s+|\s+(\d{5})$/;
// The mark of Pošte Srpske's own offices, and the operator name the international service gives it.
const OWN_MARK = 'PS';
const OWN_OPERATOR = /^Pošte Srpske\b/;
// A firewall's, CDN's or bot check's page in place of the tracker's, which can come back with HTTP 200.
const BLOCKED = /<title>\s*(?:Request Rejected|Access Denied|Attention Required|Just a moment|Web Page Blocked|Bot Verification)|requested URL was rejected|_cf_chl_opt|cf-turnstile|g-recaptcha/i;
// The page's event names, with the stage each gives (statuses.json). Others take the shared wording rules.
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
// The office sends the item back: it is on its way to the sender from this row on.
const SENT_BACK = /\breturned to sender\b/i;
const STATUS_MAP: CarrierStatusMap = { stage: (_code, wording) => STAGES.get(wording), gaps: [] };

/** Pošte Srpske's answer for one number, and whether one of its own offices or exchanges scanned the item. */
export interface PosteSrpskeAnswer { result: CarrierResult; scannedByPosteSrpske: boolean }

/** Whether a page is a firewall's or bot check's in place of the tracker's. */
export const isBlockedPage = (html: string) => BLOCKED.test(html.slice(0, 64_000));

/** A UPU S10 item number with a valid check digit, as the form takes; any post's. */
export function normalizePosteSrpskeNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!isValidS10TrackingNumber(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} tracks UPU S10 item numbers`);
  return number;
}

/** A row's time: the wall clock of a domestic row, or the instant an international row states with its offset. */
function rowTime(date: string, clock: string): Pick<CarrierEvent, 'time' | 'local_time'> {
  const day = DATE.exec(date);
  const time = CLOCK.exec(clock);
  const calendar = day ? calendarDay(Number(day[3]), Number(day[2]), Number(day[1])) : null;
  if (!calendar || !time || Number(time[1]) > 23 || Number(time[2]) > 59 || Number(time[3]) > 59) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  const local = `${calendar}T${time[1]}:${time[2]}:${time[3]}`;
  if (!time[4]) return { local_time: local };
  const stated = explicitOffsetTime(`${local}${time[4]}`);
  if (!stated) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row offset`);
  return { time: stated.iso, local_time: local };
}

/** The page's answer for one number: the item's rows newest first. */
export function parsePosteSrpskePage(html: string, raw: string): PosteSrpskeAnswer {
  const number = normalizePosteSrpskeNumber(raw);
  const $ = load(html);
  const heading = $('main > h1 > span');
  if (heading.length !== 1) {
    if (isBlockedPage(html)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without the item's heading`);
  }
  // The page names the number it answered for in its heading.
  if (clean(heading.text(), 64).toUpperCase() !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const table = $('table#tabelica');
  if (!table.length) {
    const notices = $('p.notice').map((_, node) => clean($(node).text(), 300)).get();
    if (notices.length === 2 && notices[0] === NO_INTERNATIONAL && notices[1] === NO_EVENTS) {
      throw new NotFoundError(PROVIDER, `${PROVIDER} has no item under this number`);
    }
    if (notices.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned neither rows nor its notice`);
  }
  if (table.length !== 1) throw new SchemaError(PROVIDER, `${PROVIDER} returned several tables`);
  // The first heading writes "Date and" and "Time" as two spans.
  const headings = table.find('thead th').map((_, cell) => {
    const spans = $(cell).children('span').map((__, span) => clean($(span).text(), 40)).get();
    return spans.length ? spans.join(' ') : clean($(cell).text(), 40);
  }).get();
  if (JSON.stringify(headings) !== JSON.stringify(HEADINGS)) throw new SchemaError(PROVIDER, `${PROVIDER} changed its row columns`);
  const rows = table.find('tbody > tr').toArray();
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);

  const seen = new Set<string>();
  const kept: { event: CarrierEvent; index: number }[] = [];
  let scannedByPosteSrpske = false;
  let returning = false;
  for (const row of rows) {
    const source = $(row).attr('data-source');
    const cells = $(row).children('td');
    if ((source !== 'domestic' && source !== 'gtt') || cells.length !== HEADINGS.length) {
      throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row`);
    }
    const clock = cells.eq(0).children('span').map((_, span) => clean($(span).text(), 40)).get();
    if (clock.length !== 2) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const description = clean(cells.eq(1).text(), 300);
    if (!description) throw new SchemaError(PROVIDER, `${PROVIDER} returned a row without an event`);
    // The office, then the operator: a domestic row marks it in `small`, an international one names it there
    // after the office's code in `code`.
    const place = cells.eq(2).clone();
    const operator = clean(place.find('small').text(), 120);
    place.find('small, code').remove();
    const office = clean(place.text(), 200);
    const postcode = POSTCODE.exec(office);
    const location = [office.replace(POSTCODE, '').trim(), postcode?.[1] ?? postcode?.[2]].filter(Boolean).join(', ');
    if (source === 'domestic' ? operator === OWN_MARK : OWN_OPERATOR.test(operator)) scannedByPosteSrpske = true;
    const times = rowTime(clock[0]!, clock[1]!);
    const code = clean($(row).attr('data-event'), 16);
    const key = JSON.stringify([times.time ?? times.local_time, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    returning ||= SENT_BACK.test(description);
    const mapped = STAGES.get(normalizeStatusWording(description));
    const worded = mapped ? undefined : classifyWording(description, 'in_transit');
    const read = mapped ? { stage: mapped, stage_source: 'carrier_map' }
      : worded!.source !== 'none' ? { stage: worded!.stage, stage_source: worded!.source } : {};
    const staged = returning ? { ...read, ...(read.stage ? { stage: returnLegStage(read.stage) } : {}), provider_leg: 'return' } : read;
    kept.push({ index: kept.length, event: {
      ...times, description, ...(location ? { location } : {}), ...(code ? { provider_code: code } : {}), ...staged,
    } });
  }
  if (!kept.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  // Newest first by the page's order: it lists the rows oldest first, merging both sources on one clock.
  const events = kept.sort((a, b) => b.index - a.index).map(({ event }) => event);
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    scannedByPosteSrpske,
    result: {
      status: stage ? languageStageStatus(stage) : 'unknown',
      ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
      last_status_text: latest.description!,
      last_update: latest.time ?? null,
      last_update_local: latest.local_time ?? null,
      expected_delivery: null,
      events,
    },
  };
}
