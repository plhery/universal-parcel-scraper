/**
 * Intereuropa's older tracking form, orders.intereuropa.si/ietracking, which answers one order on `GetPaketInfo.aspx` in
 * Croatian. The page always holds the same tables: the pieces' barcodes (`#barkode`), the cash on delivery, service and
 * delivery term, the sender's code, and the order's statuses newest first (`#lista`: `STATUS POŠILJKE`, `KOL`, `KG`,
 * `DATUM`, `LOKACIJA`: status, pieces, kilograms, time and place). It hides them for an order without a status, and an
 * unknown number gets them empty, or the notice "Nema podataka za pošiljku" ("no data for the shipment") in their place.
 */
import { load } from '../../core/transport/html.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { intereuropaEnglish, intereuropaStage, intereuropaWording } from './status.js';

export const PROVIDER = 'Intereuropa';
// The page is about 4 kB; a status or a piece adds a few hundred bytes.
export const INTEREUROPA_MAX_BYTES = 1024 * 1024;
// "NR", the country the order was taken in, such as SI or HR, and nine digits.
const ORDER = /^NR[A-Z]{2}\d{9}$/;
const MAX_ROWS = 300;
const HEADINGS = ['STATUS POŠILJKE', 'KOL', 'KG', 'DATUM', 'LOKACIJA'];
// "04. 11. 2026 13:05:40", on the clock that Slovenia, Croatia, Bosnia and Herzegovina and Serbia share.
const CLOCK_FORMAT = 'dd. MM. yyyy HH:mm:ss';
const ZONE = 'Europe/Ljubljana';
const KILOGRAMS = /^(\d{1,3}(?:\.\d{3})+|\d{1,6})(?:,(\d{1,3}))?$/;
// A firewall's, CDN's or bot check's page in place of the tracker's, which can come back with HTTP 200.
const BLOCKED = /<title>\s*(?:Request Rejected|Access Denied|Attention Required|Just a moment|Web Page Blocked)|requested URL was rejected|_cf_chl_opt|cf-turnstile|g-recaptcha/i;

/** Whether a page is a firewall's or bot check's in place of the tracker's. */
export const isBlockedPage = (html: string) => BLOCKED.test(html.slice(0, 64_000));

/** An order number; the form finds no order by a piece's barcode. */
export function normalizeIntereuropaNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!ORDER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} tracks orders by NR, two letters and nine digits`);
  return number;
}

/** Kilograms with a decimal comma, "1,25"; a dash or a zero says nothing. */
function kilograms(text: string): number | undefined {
  const match = KILOGRAMS.exec(text);
  const weight = match ? Number(`${match[1]!.replaceAll('.', '')}.${match[2] ?? '0'}`) : 0;
  return weight > 0 ? weight : undefined;
}

/** The page's answer for one order: its statuses newest first, in English. */
export function parseIntereuropaPage(html: string, raw: string): CarrierResult {
  const number = normalizeIntereuropaNumber(raw);
  const $ = load(html);
  const list = $('table#lista');
  const named = $('span#Label1');
  if (list.length !== 1 || named.length !== 1) {
    if (isBlockedPage(html)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its tables`);
  }
  if (clean(named.text(), 64).toUpperCase() !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  const [headings, ...rows] = list.find('tr').toArray();
  const cells = (row: (typeof rows)[number]) => $(row).children('td').map((_, cell) => clean($(cell).text(), 300)).get();
  if (!headings || JSON.stringify(cells(headings)) !== JSON.stringify(HEADINGS)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} changed its status columns`);
  }
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
  if (!rows.length) {
    // An order it holds without a status still lists its pieces.
    if ($('table#barkode tr').length > 1) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
    throw new NotFoundError(PROVIDER, `${PROVIDER} has no order under this number`);
  }

  const seen = new Set<string>();
  const weights = new Set<number>();
  const kept: { event: CarrierEvent & { time: string; description: string; stage?: Stage }; at: number; index: number }[] = [];
  for (const [index, row] of rows.entries()) {
    const [wording, , weight, clock, location, ...rest] = cells(row);
    const time = zonedTime(clock, CLOCK_FORMAT, ZONE);
    if (!wording || !time || location === undefined || rest.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status row`);
    const heavy = kilograms(weight!);
    if (heavy) weights.add(heavy);
    const key = JSON.stringify([wording, time.iso, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const own = intereuropaWording(wording);
    const listed = normalizeStatusWording(own);
    const stage = intereuropaStage(listed);
    const english = intereuropaEnglish(listed);
    kept.push({ at: time.timestamp, index, event: { time: time.iso, description: english ?? own,
      ...(english && own === wording ? { original_description: wording } : {}), ...(location ? { location } : {}), ...(stage ? { stage, stage_source: 'carrier_map' } : {}) } });
  }
  // Newest first, as the page lists them; statuses of one second keep its order.
  kept.sort((a, b) => b.at - a.at || a.index - b.index);
  const latest = kept[0]!.event;
  const stage = kept.find(({ event }) => event.stage)?.event.stage;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' as const } : {}),
    last_status_text: latest.description,
    last_update: latest.time,
    expected_delivery: null,
    // The statuses of an order handled in parts can each weigh another part.
    ...(weights.size === 1 ? { weight_kg: [...weights][0]! } : {}),
    // A status the map does not know could be the delivery: the answer says it is not whole, so a provider is asked too.
    ...(kept.some(({ event }) => !event.stage) ? { history_truncated: true } : {}),
    events: kept.map(({ event }) => event),
  };
}
