/**
 * Reliable Logistics' tracker, its ShipEzee system. The tracking page at `shipezee.com/custtracking` takes the
 * number as `tracknbr` and renders the answer on the server. A number it cannot locate gets a warning that
 * names it ("Cannot locate shipment with barcode: …", phrase `CustTrackingCannotLocate`). A shipment gets a
 * `#trackv2` block whose data attributes give its delivery and estimated delivery dates, and a timeline
 * `#tv2timeline` of events, newest first: `li.tv2-event` with the event's code (`data-code`, a number or its
 * name), time (`data-dt`), city and province, and its words in `.tv2-event-desc`. The page's script
 * (`tracking_v2.js`) reads exactly these.
 *
 * The script reads an event's time as the browser's own clock, and the page shows it so: a time without an
 * offset is a wall clock.
 */
import { load } from '../../core/transport/html.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { shipezeeCode, shipezeeStage, statusMap } from './status.js';

export const PROVIDER = 'Reliable Logistics';
// The page with no answer is about 100 kB of the site's own layout; a long timeline stays well under this.
export const RELIABLE_MAX_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS = 300;
// ShipEzee publishes no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-03-14 10:32:05" or an ISO time, with or without seconds, fractions and an offset.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf|Request Rejected/i;

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A Reliable Logistics number, upper case and without spaces, as the tracking page sends it. */
export function normalizeReliableNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** Whether the date and time are real ones. */
function realClock(year: number, month: number, day: number, hour = 0, minute = 0): boolean {
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day
    && check.getUTCHours() === hour && check.getUTCMinutes() === minute;
}

/** An event's time: an instant when it states its offset, else a wall clock. */
function readClock(value: string): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = CLOCK.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  if (!realClock(year, month, day, hour, minute) || Number(match[6] ?? 0) > 59) return null;
  const wall = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (!match[7]) return { local_time: wall };
  const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  return { time: new Date(`${wall}${offset}`).toISOString() };
}

/** A calendar day from a date the block gives, such as its estimate. */
function readDay(value: string | undefined): string | null {
  const match = DAY.exec(clean(value ?? '', 40));
  if (!match || !realClock(Number(match[1]), Number(match[2]), Number(match[3]))) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/** The tracking page's answer for one number: its events newest first, staged by their codes, and its dates. */
export function parseReliablePage(html: string, raw: string): CarrierResult {
  const number = normalizeReliableNumber(raw);
  const $ = load(html);
  const box = $('#trackv2').first();
  if (!$('.trackv2-page').length && !box.length) {
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new TransportError(PROVIDER, `${PROVIDER} answered with a block page`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its tracker`);
  }
  // The search box keeps the number the page looked up.
  const echoed = squeeze(clean($('.tv2-search input[name="tracknbr"]').first().attr('value') ?? '', 80));
  if (echoed && echoed !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const missing = $('[phrase="CustTrackingCannotLocate"]').first();
  if (missing.length) {
    if (squeeze(clean(missing.attr('phrasearg1') ?? '', 80)) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
    throw new NotFoundError(PROVIDER);
  }
  // The landing page, or another warning: the tracker did not look the number up.
  if (!box.length) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not look the number up`);

  const items = $('#tv2timeline .tv2-event').toArray();
  if (items.length > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many events`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const item of items) {
    const row = $(item);
    const given = clean(row.attr('data-code') ?? '', 60);
    const code = given ? shipezeeCode(given) : undefined;
    const description = clean(row.find('.tv2-event-desc').first().text(), 300);
    if (!description) continue;
    const when = readClock(clean(row.attr('data-dt') ?? '', 40));
    if (!when) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid event time`);
    const location = [clean(row.attr('data-city') ?? '', 80), clean(row.attr('data-province') ?? '', 40)].filter(Boolean).join(', ');
    const key = JSON.stringify([when, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = shipezeeStage(code, description);
    const providerCode = code ?? given;
    events.push({ ...when, description, ...(location ? { location } : {}), ...(providerCode ? { provider_code: providerCode } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) {
    if (!items.length && !$('#tv2timeline, .tv2-noevents').length) throw new SchemaError(PROVIDER, `${PROVIDER} returned a shipment without its timeline`);
    throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  }

  // Newest first, as the page lists them; the page's own order breaks ties.
  const sortKey = (event: CarrierEvent) => event.time ?? event.local_time!;
  events.sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0));
  const latest = events[0]!;
  // The block's delivery date marks the shipment delivered, as the page shows it.
  const delivered = clean(box.attr('data-delivered') ?? '', 40) !== '';
  const lead = leadingScan(events, statusMap);
  const stage: Stage | undefined = delivered ? 'delivered' : lead?.stage as Stage | undefined;
  const town = [clean(box.attr('data-dest-city') ?? '', 80), clean(box.attr('data-dest-province') ?? '', 40)].filter(Boolean).join(', ');
  const estimate = delivered ? null : readDay(box.attr('data-est')) ?? readDay(box.attr('data-est2'));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: delivered ? 'carrier_map' : lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: estimate,
    // A town a scan already names says nothing more.
    ...(town && !events.some((event) => event.location === town) ? { receiver_address: town } : {}),
    events,
  };
}
