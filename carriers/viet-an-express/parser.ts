/**
 * Viet An Express's tracking page, `tracking-2?tracking_num={number}`, rendered on the server. A
 * result block marked `data-trk-status="found"` holds a summary (the air waybill, a status that
 * reads "Updating" until it is set, the origin, the ship date, the destination town and country and
 * an estimate) and Viet An's own rows, then a block of the destination courier's rows. Each row
 * list gives a day, then its rows with a time on a wall clock, an activity and a place. A number
 * Viet An does not hold gets a block marked `data-trk-status="not_found"` that repeats the number
 * beside a placeholder, "Shipment information received", which is no shipment.
 */
import { load, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type ClassifiedWording } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { vietAnStage } from './status.js';

export const PROVIDER = 'Viet An Express';
export const VIET_AN_MAX_BYTES = 1024 * 1024;
// Air waybills are seven digits, given in sequence. This keeps a margin for their growth.
const NUMBER = /^\d{6,10}$/;
const MAX_ROWS = 400;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^(\d{2}):(\d{2})$/;
// The summary's status until Viet An sets one.
const UNSET = /^updating$/i;
// Bot checks and block pages a CDN or firewall could put in place of the page.
const BLOCKED = /_cf_chl_opt|cf-turnstile|g-recaptcha|h-captcha|_Incapsula_Resource|AwsWafIntegration|awswaf\.com|<title>\s*(?:Just a moment|Attention Required|Access Denied|403 Forbidden)/i;

/** A Viet An Express air waybill, digits alone. */
export function normalizeVietAnNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} air waybills are six to ten digits`);
  return number;
}

function invalid(message: string): never {
  throw new SchemaError(PROVIDER, message);
}

const text = ($: CheerioAPI, node: AnyNode) => clean($(node).text(), 200);

/**
 * A row list's scans in the page's order: each day row sets the day of the rows after it. Rows
 * without an activity are the page's hidden fillers.
 */
function rows($: CheerioAPI, table: AnyNode): CarrierEvent[] {
  let day: string | null = null;
  const events: CarrierEvent[] = [];
  const list = $(table).find('tr').toArray();
  if (list.length > MAX_ROWS) invalid(`${PROVIDER} returned too many rows`);
  for (const row of list) {
    if ($(row).children('th').length) continue;
    const cells = $(row).children('td').toArray();
    if (cells.length === 1) {
      const value = text($, cells[0]!);
      if (!DAY.test(value) || !DateTime.fromISO(value).isValid) invalid(`${PROVIDER} returned an unreadable day`);
      day = value;
      continue;
    }
    if (cells.length !== 3) invalid(`${PROVIDER} returned a row of another shape`);
    // The activity cell repeats the place for small screens.
    const activity = clean($(cells[1]).clone().children('.isMobile').remove().end().text(), 200);
    if (!activity) continue;
    const time = TIME.exec(text($, cells[0]!));
    if (!day || !time || Number(time[1]) > 23 || Number(time[2]) > 59) invalid(`${PROVIDER} returned a row with an unreadable time`);
    const place = text($, cells[2]!);
    const staged = vietAnStage(activity);
    events.push({
      local_time: `${day}T${time[1]}:${time[2]}`, description: activity,
      ...(place ? { location: place } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    });
  }
  return events;
}

/** Rows newest first by their wall clocks; rows of one minute keep the page's order. */
function newestFirst(events: CarrierEvent[]): CarrierEvent[] {
  return events.map((event, index) => ({ event, index }))
    .sort((a, b) => b.event.local_time!.localeCompare(a.event.local_time!) || a.index - b.index).map(({ event }) => event);
}

/** The summary cell after the heading that reads `label`. */
function summary($: CheerioAPI, table: AnyNode[], label: RegExp): string {
  const heading = $(table).find('th').toArray().find((cell) => label.test(text($, cell)));
  return heading ? clean($(heading).next('td').text(), 120) : '';
}

/** The air waybill's status and rows, read from the tracking page's result for the whole number. */
export function parseVietAn(body: string, raw: string): CarrierResult {
  const number = normalizeVietAnNumber(raw);
  const $ = load(body);
  const block = $('.vae-trk-result');
  if (!block.length) {
    if (BLOCKED.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
    invalid(`${PROVIDER} returned a page without its result`);
  }
  if (block.length !== 1) invalid(`${PROVIDER} returned more than one result`);

  const state = block.attr('data-trk-status');
  if (state === 'not_found') {
    const shown = normalizeTrackingNumber(clean(block.find('#divNotFound b').first().text(), 40));
    if (shown !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
    throw new NotFoundError(PROVIDER);
  }
  if (state !== 'found') invalid(`${PROVIDER} returned a result of another kind`);

  const header = block.find('table.headerTable').toArray();
  if (header.length !== 1) invalid(`${PROVIDER} returned a result without its summary`);
  const shown = normalizeTrackingNumber(clean($(header).find('th b').first().text(), 40));
  if (!shown) invalid(`${PROVIDER} returned a result without its air waybill`);
  if (shown !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another air waybill`);

  const own = block.find('table.dataTable').toArray().filter((table) => $(table).attr('id') === `detail_${number}`);
  const courier = block.find('.divCustom').toArray().filter((part) => $(part).attr('id') === `divCustom_${number}`);
  if (own.length > 1 || courier.length > 1) invalid(`${PROVIDER} returned the air waybill's rows twice`);
  const ownRows = newestFirst(own.flatMap((table) => rows($, table)));
  const courierRows = newestFirst($(courier).find('table').toArray().flatMap((table) => rows($, table)));
  const events = newestFirst([...ownRows, ...courierRows]);

  const statusSpan = block.find('span').toArray().find((span) => $(span).attr('id') === `spanStatus_${number}`);
  const status = statusSpan ? text($, statusSpan) : '';
  const named = status && !UNSET.test(status) ? status : '';
  if (!named && !events.length) throw new NoHistoryError(PROVIDER);

  // The status the summary names, else the destination courier's newest row once it has any, else
  // Viet An's. The courier holds the parcel after Viet An hands it over; Viet An's later rows are
  // its customs paperwork, as a London parcel's customs update two hours after its delivery.
  const newest = events[0];
  const lead = courierRows[0] ?? ownRows[0];
  const staged: ClassifiedWording | null = (named ? vietAnStage(named) : null)
    ?? (lead?.stage ? { stage: lead.stage, source: lead.stage_source ?? 'carrier_map' } as ClassifiedWording : null);
  // "LONDON - United Kingdom": the recipient's town, then the country.
  const to = summary($, header, /^To:?$/i);
  const destination = countryCode(to.split(' - ').at(-1) ?? '');
  const town = to.split(' - ').slice(0, -1).join(' - ').trim();
  return {
    status: staged ? languageStageStatus(staged.stage) : 'unknown',
    ...(staged ? { current_stage: staged.stage, current_stage_source: staged.source } : {}),
    last_status_text: named || lead?.description || null,
    last_update: null,
    ...(newest?.local_time ? { last_update_local: newest.local_time } : {}),
    expected_delivery: null,
    ...(destination ? { destination_country: destination } : {}),
    ...(/\p{L}/u.test(town) ? { receiver_address: town } : {}),
    ...(events.length ? {} : { summary_only: true }),
    events,
  };
}
