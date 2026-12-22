/**
 * iBuy's waybill lookup, `www.ibuywl.com/yundan/status.php?ydh=`. The page draws a table for each
 * waybill it holds, the number in its head. Its rows are iBuy's own steps with the clock in bold:
 * those before it handed the parcel to a courier, a placeholder its script fills from
 * `yundan/call/status_ajax.php` with the courier's rows, then those after. The step that hands the
 * parcel over names the courier and its number. A number it does not hold gets no table.
 */
import { load, type CheerioAPI } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { ibuyStage, statusMap } from './status.js';

export const PROVIDER = 'iBuy Logistics';
export const IBUY_MAX_BYTES = 512 * 1024;
// Waybills seen are CNIBUY, nine digits (year, month and a sequence) and DE: the destination, iBuy and the
// origin. The lookup takes no other number, so this keeps a margin around that shape for iBuy's other lines.
const NUMBER = /^[A-Z]{2}IBUY\d{6,12}[A-Z]{2}$/;
/**
 * iBuy's backend writes its own steps on Beijing time: its label for the courier comes hours before that
 * courier's pickup in Germany on Beijing time, and after it on German time.
 */
export const IBUY_ZONE = 'Asia/Shanghai';
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?::(\d{2}))?$/;
// The courier's place, in brackets before its wording, as "[Germany]Export parcel center.".
const RELAYED = /^\[([^\]]{1,80})\]\s*(.+)$/s;
// DHL's German name for the People's Republic.
const PLACES: Readonly<Record<string, string>> = { 'China VR': 'China' };
const RELAY = /^status_ajax_msg(\d{1,12})$/;
// The courier and its number, as "DHL(国际件)：CB100959254DE".
const HANDOFF = /^(.{1,40}?)\s*[：:]\s*([A-Z0-9]{6,40})$/;
/** The couriers iBuy names, by the catalog id that tracks them. */
const PARTNERS: readonly (readonly [RegExp, string])[] = [[/^DHL\b/i, 'dhl']];
// The notice under the tables, which the page shows whether or not it found the number.
const NOTICE = /查询到\s*\S*\s*个单号/;
// Bot checks and block pages a CDN or firewall could put in place of the page.
const BLOCKED = /_cf_chl_opt|cf-turnstile|g-recaptcha|h-captcha|_Incapsula_Resource|AwsWafIntegration|awswaf\.com|<title>\s*(?:Just a moment|Attention Required|Access Denied|403 Forbidden)/i;
const MAX_ROWS = 300;

/** An iBuy waybill in upper case, without spaces or separators. */
export function normalizeIbuyNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are two letters, IBUY, digits and two letters`);
  return number;
}

function invalid(message: string): never {
  throw new SchemaError(PROVIDER, message);
}

/** A row's wall clock as `yyyy-MM-ddTHH:mm:ss`, checked against the calendar. */
function wallClock(text: string): string {
  const parts = WALL_CLOCK.exec(text);
  if (!parts) invalid(`${PROVIDER} returned an invalid scan time`);
  const local = `${parts[1]}T${parts[2]}:${parts[3] ?? '00'}`;
  // Luxon rolls a date it does not have over; only a clock that reads back unchanged is kept.
  const read = DateTime.fromISO(local, { zone: 'UTC' });
  if (!read.isValid || read.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) invalid(`${PROVIDER} returned an invalid scan time`);
  return local;
}

function staged(event: CarrierEvent): CarrierEvent {
  const stage = ibuyStage(event.description!);
  return stage ? { ...event, stage: stage.stage, stage_source: stage.source } : event;
}

/** One of iBuy's own steps, dated on its backend's clock. */
function ownStep(clock: string, description: string): CarrierEvent {
  const local = wallClock(clock);
  const time = firstOccurrence(DateTime.fromISO(local, { zone: IBUY_ZONE })).toISO({ suppressMilliseconds: true })!;
  return staged({ time, local_time: local, time_zone: IBUY_ZONE, time_zone_basis: 'carrier', description });
}

/** The courier iBuy handed the parcel to and its number, when the catalog tracks that courier and the number is one of its own. */
function handoff(text: string): { delivery_carrier: string; delivery_tracking_number: string } | null {
  const parts = HANDOFF.exec(text);
  if (!parts) return null;
  const partner = PARTNERS.find(([label]) => label.test(parts[1]!))?.[1];
  const number = normalizeTrackingNumber(parts[2]!);
  if (!partner || !(detectCarrierMatch(number).candidates as string[]).includes(partner)) return null;
  return { delivery_carrier: partner, delivery_tracking_number: number };
}

export interface IbuyPage {
  /** iBuy's steps before the hand-over, oldest first. */
  before: CarrierEvent[];
  /** iBuy's steps after it, oldest first. */
  after: CarrierEvent[];
  /** The id the page asks `status_ajax.php` for the courier's rows with, when it has handed the parcel over. */
  relay: string | null;
  partner: { delivery_carrier: string; delivery_tracking_number: string } | null;
}

function waybillTable($: CheerioAPI, number: string) {
  const tables = $('table').toArray().filter((table) => {
    const head = clean($(table).find('thead th').first().text(), 80);
    return head !== '' && normalizeTrackingNumber(head) === number;
  });
  if (tables.length > 1) invalid(`${PROVIDER} returned the waybill more than once`);
  return tables[0];
}

/**
 * The page for the whole waybill. A table for another waybill is inconclusive; no table under the
 * page's notice is not found.
 */
export function parseIbuyPage(body: string, raw: string): IbuyPage {
  const number = normalizeIbuyNumber(raw);
  const $ = load(body);
  const table = waybillTable($, number);
  if (!table) {
    if (BLOCKED.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
    if ($('table thead th').length) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another waybill`);
    if (NOTICE.test(clean($('.gray2').text(), 2_000))) throw new NotFoundError(PROVIDER);
    invalid(`${PROVIDER} returned a page without its waybill`);
  }
  const rows = $(table).find('tbody > tr').toArray();
  if (rows.length > MAX_ROWS) invalid(`${PROVIDER} returned an oversized history`);
  const page: IbuyPage = { before: [], after: [], relay: null, partner: null };
  for (const row of rows) {
    const placeholder = $(row).find('span[id^="status_ajax_msg"]').first();
    if (placeholder.length) {
      const id = RELAY.exec(placeholder.attr('id') ?? '');
      if (!id || page.relay) invalid(`${PROVIDER} returned an invalid courier placeholder`);
      page.relay = id[1]!;
      continue;
    }
    const cells = $(row).children('td').toArray();
    if (cells.length !== 2) invalid(`${PROVIDER} returned an invalid row`);
    const clock = clean($(cells[0]).find('strong').first().text(), 40);
    if (!clock) invalid(`${PROVIDER} returned a row without its time`);
    const status = $(cells[1]).clone();
    const courier = clean(status.find('font').first().text(), 120);
    status.find('font').remove();
    const description = clean(status.text(), 200);
    if (!description) invalid(`${PROVIDER} returned a row without its status`);
    (page.relay ? page.after : page.before).push(ownStep(clock, description));
    page.partner ??= courier ? handoff(courier) : null;
  }
  if (!page.before.length && !page.after.length) invalid(`${PROVIDER} returned a waybill without its steps`);
  return page;
}

/**
 * The courier's rows `status_ajax.php` relays, newest first: a wall clock and the wording, after
 * the courier's place in brackets. The note under them says when iBuy last asked the courier; it is
 * not a scan. A reply without rows has none.
 */
export function parseIbuyRelay(body: string): CarrierEvent[] {
  // The rows come without their table, which an HTML parser would drop them for.
  const $ = load(`<table>${body}</table>`);
  const events: CarrierEvent[] = [];
  for (const row of $('tr').toArray()) {
    const cells = $(row).children('td').toArray();
    if (cells.length !== 2 || $(cells[1]).hasClass('gray2')) continue;
    const clock = clean($(cells[0]).text(), 40);
    const text = clean($(cells[1]).text(), 300);
    if (!clock && !text) continue;
    if (!clock || !text) invalid(`${PROVIDER} relayed an invalid courier row`);
    const placed = RELAYED.exec(text);
    const place = placed ? clean(placed[1], 80) : '';
    const description = placed ? clean(placed[2], 300) : text;
    events.push(staged({ local_time: wallClock(clock), description,
      ...(place ? { location: Object.hasOwn(PLACES, place) ? PLACES[place]! : place } : {}) }));
    if (events.length > MAX_ROWS) invalid(`${PROVIDER} relayed an oversized history`);
  }
  return events;
}

/** The waybill's history, newest first: iBuy's steps around the courier's rows, in the page's order. */
export function ibuyResult(page: IbuyPage, relayed: readonly CarrierEvent[] = []): CarrierResult {
  const events = [...page.before, ...[...relayed].reverse(), ...page.after].reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const delivered = stage === 'delivered' ? lead : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(!latest.time && latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    ...(delivered?.time ? { delivered_at: delivered.time } : {}),
    ...(page.partner ?? {}),
    events,
  };
}
