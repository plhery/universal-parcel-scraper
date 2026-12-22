/**
 * Fast.Est's orders on Transitpoint, its delivery-management service: `transitpoint.us/tracking/<account>/<reference>`
 * renders the order on the server. Each order is a `.tracking-step`, headed by its reference and Transitpoint's own
 * id (`.tracking-number`, "Rif: … ID: …"), the goods (`.tracking-name`), the quantity, the last update (`.tracking-date`,
 * "Ultimo Agg. 31/07/2023 11:27") and a progress bar labelled with the current status (`.tracking-bar`). Its history
 * lists each step (`li.list__item`) with a status (`.list__title`), a sentence about it (`.list__description`), and
 * under `.list__delivery` the date and time and who acted. A reference the account does not hold gets the notice
 * "Non ho trovato nessuna informazione!".
 *
 * The page states no zone, so a step keeps its wall clock. The goods, who acted, the map's coordinates and the
 * zone hub's contacts are not read.
 */
import { load } from '../../core/transport/html.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Fast.Est';
export const FAST_EST_MAX_BYTES = 1024 * 1024;
const MAX_ORDERS = 20;
const MAX_EVENTS = 300;
// Transitpoint publishes no layout: 5 to 40 letters, digits, dots, dashes and underscores with a digit, which
// fit in the page's address as they are.
const NUMBER = /^(?=[A-Z._-]*\d)[A-Z0-9][A-Z0-9._-]{4,39}$/;
const NOT_FOUND = /Non ho trovato nessuna informazione/i;
const CHALLENGE = /captcha|cf-chl|_cf_chl_opt|<title>\s*(?:Just a moment|Access denied|Attention Required)|request rejected/i;
const REFERENCE = /^Rif\s*[:.]?\s*(.+)$/i;
const CLOCK = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

// The statuses Transitpoint was seen to give Fast.Est's orders, whole, with the stage each means; null keeps the stage before it.
const WORDED: ReadonlyMap<string, Stage | null> = new Map(statuses.entries
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage | null]));

/** A status's stage from the map, by the status or a step's sentence that starts with it. */
function mapped(wording: string): Stage | null | undefined {
  const normalized = normalizeStatusWording(wording);
  if (WORDED.has(normalized)) return WORDED.get(normalized);
  for (const [status, stage] of WORDED) if (normalized.startsWith(status)) return stage;
  return undefined;
}

/** Transitpoint's statuses carry no codes: the map stages the ones seen, the shared rules the others. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => mapped(wording) ?? undefined, gaps: [] };

/** A Fast.Est reference, upper case and without spaces, as the page's address takes it. */
export function normalizeFastEstNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? raw.toUpperCase().replace(/\s+/gu, '') : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} references are 5 to 40 letters and digits`);
  return number;
}

/** A step's wall clock, `31/07/2023 11:27`, checked as a real date and time. */
function wallClock(value: string): string | null {
  const match = CLOCK.exec(value);
  if (!match) return null;
  const [day, month, year, hour, minute] = match.slice(1, 6).map(Number) as [number, number, number, number, number];
  const second = Number(match[6] ?? 0);
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute
    || check.getUTCSeconds() !== second) return null;
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

/** A step's text: its sentence when that starts with the status, as most do, else the status and the sentence. */
function wording(status: string, sentence: string): string {
  if (!sentence) return status;
  if (!status || normalizeStatusWording(sentence).startsWith(normalizeStatusWording(status))) return sentence;
  return `${status}: ${sentence}`;
}

/** The orders under the reference asked for, their steps newest first, staged by Transitpoint's statuses. */
export function parseFastEstPage(html: string, raw: string): CarrierResult {
  const number = normalizeFastEstNumber(raw);
  const $ = load(html);
  const orders = $('.tracking-step');
  if (!orders.length) {
    if ($('.alert').toArray().some((alert) => NOT_FOUND.test($(alert).text()))) throw new NotFoundError(PROVIDER);
    if (CHALLENGE.test(html.slice(0, 16_384))) throw new ChallengeError(PROVIDER, `${PROVIDER} asked for a verification`);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without an order`);
  }
  if (orders.length > MAX_ORDERS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many orders`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  let matched = 0;
  let rows = 0;
  for (const order of orders.toArray()) {
    const heading = clean($(order).find('.tracking-number b').first().text(), 120);
    const reference = REFERENCE.exec(heading)?.[1]?.replace(/\s+/gu, '').toUpperCase();
    if (!reference) throw new SchemaError(PROVIDER, `${PROVIDER} returned an order without its reference`);
    if (reference !== number) continue;
    matched += 1;
    for (const item of $(order).find('li.list__item').toArray()) {
      if (++rows > MAX_EVENTS) throw new SchemaError(PROVIDER, `${PROVIDER} returned too many steps`);
      const status = clean($(item).find('.list__title').first().text(), 200);
      const sentence = clean($(item).find('.list__description').first().text(), 400);
      const description = wording(status, sentence);
      if (!description) continue;
      // The first column under the step is its date and time; the second, who acted, is not read.
      const local = wallClock(clean($(item).find('.list__delivery .col-auto').first().text(), 40));
      if (!local) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step time`);
      const key = JSON.stringify([local, description]);
      if (seen.has(key)) continue;
      seen.add(key);
      const stage = mapped(status || description);
      const worded = stage === undefined ? classifyWording(status || description, 'in_transit') : null;
      events.push({ local_time: local, description,
        ...(stage ? { stage, stage_source: 'carrier_map' } : worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {}) });
    }
  }
  if (!matched) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another reference`);
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; the page lists them oldest first, so its order, reversed, breaks ties.
  events.reverse();
  events.sort((a, b) => (a.local_time! < b.local_time! ? 1 : a.local_time! > b.local_time! ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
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
