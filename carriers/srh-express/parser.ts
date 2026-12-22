/**
 * SRH Express's search page, `/index/index/search?express_no=<numbers>`, is rendered by the server. It echoes the
 * numbers in its text box and lists, under "物流跟踪信息", one `.infos` block per waybill it found: the waybill's own
 * number with its state in brackets, its transfer number, and its scan rows (`.itemAct`), each a wall clock and a text
 * that starts with the place in brackets. A number it does not hold gets no block.
 */
import { load } from '../../core/transport/html.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { srhExpressStage } from './status.js';

export const CARRIER = 'srh-express';
export const PROVIDER = 'SRH Express';
export const MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 300;
// One number: the page splits its text box on commas and line breaks. Its own are SR and nine digits.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,40}$/;
const WALL = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const PLACE = /^【([^【】]{1,60})】\s*/u;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|sucuri|captcha|安全验证|访问验证/i;

const squash = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** An SRH Express number, upper case and without spaces. */
export function normalizeSrhExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squash(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(CARRIER, `${PROVIDER} numbers are 5 to 40 letters, digits and hyphens`);
  return number;
}

/** Whether a reply is a browser check a CDN or a firewall put in place of the page. */
export const isChallenge = (body: string): boolean => CHALLENGE.test(body.slice(0, 64_000));

function wallClock(value: string): string {
  const match = WALL.exec(value);
  if (!match) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid scan time`);
  const [, year, month, day, hour, minute, second] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
  if (date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day) || Number(hour) > 23 || Number(second) > 59) {
    throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid scan time`);
  }
  return `${year}-${month}-${day}T${hour}:${minute}:${second}`;
}

/**
 * The waybill the page found for the number, asked by its own number or by its transfer number. The waybill's state
 * beside its number gives the stage when the map knows it, as the page shows only some of the scans behind it; the
 * rows keep their wall clocks, which name no zone.
 */
export function parseSrhExpressPage(html: string, raw: string): CarrierResult {
  const number = normalizeSrhExpressNumber(raw);
  const $ = load(html);
  const box = $('textarea#express_no');
  const results = $('div.box');
  if (box.length !== 1 || results.length !== 1 || !results.find('.top').text().includes('物流跟踪信息')) {
    if (isChallenge(html)) throw new ChallengeError(CARRIER, `${PROVIDER} answered with a browser check`);
    throw new SchemaError(CARRIER, `${PROVIDER} returned a page without its results`);
  }
  if (squash(clean(box.text(), 200)) !== number) throw new IndeterminateError(CARRIER, `${PROVIDER} kept another number`);

  const blocks = results.find('.infos').toArray();
  if (!blocks.length) throw new NotFoundError(CARRIER, `${PROVIDER} has no waybill under this number`);
  const waybills = blocks.map((block) => {
    const titles = $(block).children('.sTitle');
    const head = titles.eq(0).find('.left > span').first();
    const state = clean(head.children('span').text(), 80).replace(/^【\s*|\s*】$/gu, '').trim();
    const own = /Consignment No[：:]\s*([A-Z0-9-]+)/i.exec(clean(head.text(), 200))?.[1];
    const transfer = /Transfer No[：:]\s*([A-Z0-9-]*)/i.exec(clean(titles.eq(1).text(), 200))?.[1];
    if (!own) throw new SchemaError(CARRIER, `${PROVIDER} returned a waybill without its number`);
    return { block, state, own: squash(own), transfer: transfer ? squash(transfer) : '' };
  });
  const named = waybills.filter((waybill) => waybill.own === number || waybill.transfer === number);
  if (named.length !== 1) throw new IndeterminateError(CARRIER, `${PROVIDER} returned another waybill`);
  const waybill = named[0]!;

  const rows = $(waybill.block).find('.iList > .itemAct').toArray();
  if (rows.length > MAX_ROWS) throw new SchemaError(CARRIER, `${PROVIDER} returned too many scans`);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const row of rows) {
    const cells = $(row).children('div');
    if (cells.length < 2) throw new SchemaError(CARRIER, `${PROVIDER} returned an invalid scan`);
    const localTime = wallClock(clean(cells.first().text(), 40));
    const text = clean(cells.last().text(), 500);
    const place = PLACE.exec(text);
    const description = place ? text.slice(place[0].length).trim() : text;
    if (!description) continue;
    const location = place?.[1]?.trim();
    const key = JSON.stringify([localTime, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const worded = srhExpressStage(description);
    events.push({ local_time: localTime, description, ...(location ? { location } : {}),
      ...(worded ? { stage: worded.stage, stage_source: worded.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(CARRIER);
  events.sort((a, b) => b.local_time!.localeCompare(a.local_time!));
  const latest = events[0]!;
  const stated = waybill.state ? srhExpressStage(waybill.state) : null;
  const scan = events.find((event) => event.stage);
  const stage = (stated?.stage ?? scan?.stage) as Stage | undefined;
  const source = stated?.source ?? scan?.stage_source;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source ?? 'carrier_map' } : {}),
    last_status_text: waybill.state || latest.description!,
    last_update: null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    canonical_tracking_number: waybill.own,
    ...(waybill.transfer && waybill.transfer !== waybill.own ? { delivery_tracking_number: waybill.transfer } : {}),
    events,
  };
}
