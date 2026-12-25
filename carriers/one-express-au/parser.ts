import { load, type CheerioAPI } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, countryTimeZone, firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { oneExpressStage, statusMap } from './status.js';

export const PROVIDER = 'OneExpress';
export const CARRIER = 'one-express-au';
// A parcel's page is about three kilobytes.
export const ONE_EXPRESS_MAX_BYTES = 512 * 1024;
// Letters and digits with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,30}$/;
// "2026-10-05 09:00:00", a wall clock.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
// The two buttons over the rows: OneExpress's own number, and the delivering carrier's or 暂未更新 (not known yet).
const OWN = /^一速递单号\s*[:：]\s*([A-Za-z0-9 -]{1,64})$/u;
const PARTNER = /^派件方单号\s*[:：]\s*([A-Za-z0-9-]{6,40})$/u;
const MISSING = /^单号【\s*([A-Za-z0-9 -]{1,64}?)\s*】未找到追踪信息/u;
// The jump page ThinkPHP shows for a verify code that does not match the picture.
const REFUSED = /^验证码错误/u;
// A row's country, ahead of its text: "CHINA: Processed at origin facility".
const COUNTRY = /^([A-Z][A-Z .'-]{2,40}?)\s*[:：]\s*\S/;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|acw_sc__v2|aliyun_waf|<title>\s*(?:滑动验证|验证码|安全验证|访问受限|访问被拒绝)/i;
const MAX_ROWS = 300;

/** A parcel number on OneExpress's tracker, without spaces or hyphens. */
export function normalizeOneExpressNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'OneExpress numbers are 8 to 30 letters and digits');
  return number;
}

/** Whether a page is a browser check a CDN or a cloud firewall put in place of the tracker. */
export function isChallenge(body: string): boolean {
  return CHALLENGE.test(body.slice(0, 64_000));
}

/** Whether the page is the tracker's refusal of the verify code sent with the number. */
export function oneExpressRefusedCode(html: string): boolean {
  return REFUSED.test(clean(load(html)('.system-message p.error').first().text(), 200));
}

function wallClock(value: string): string {
  const match = CLOCK.exec(clean(value, 40));
  const local = match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}` : '';
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!match || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
  }
  return local;
}

/** The numbers the page's buttons, or its line for a parcel it does not know, name. */
function named($: CheerioAPI, selector: string, pattern: RegExp): string[] {
  return $(selector).toArray().flatMap((element) => pattern.exec(clean($(element).text(), 300))?.[1] ?? []).map(normalizeTrackingNumber);
}

/** The delivering carrier's number, with that carrier when detection is sure of it. */
function handoffOf(onward: string | undefined, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  if (!onward || onward === number || !/\d/.test(onward)) return {};
  const match = detectCarrierMatch(onward);
  return { ...(match.confidence === 'high' && match.carrier !== 'unknown' ? { delivery_carrier: match.carrier } : {}), delivery_tracking_number: onward };
}

/**
 * OneExpress's history for one parcel, newest first, from the page its form posts to: a button that names the number,
 * one with the delivering carrier's number once it has one, then rows oldest first, each a wall clock and a text, most
 * after the country they were made in. 单号【…】未找到追踪信息 for the number asked is the tracker's answer for a parcel it
 * does not know. A row naming a country that keeps one clock is dated on it; the others, and one dated after the lookup,
 * keep their wall clock.
 */
export function parseOneExpress(html: string, raw: string, readAt = Date.now()): CarrierResult {
  const number = normalizeOneExpressNumber(raw);
  if (isChallenge(html)) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const $ = load(html);
  if ($('.system-message').length) throw new SchemaError(PROVIDER, `${PROVIDER} answered its search with an error page`);
  const own = named($, 'button', OWN);
  const missing = named($, 'h4', MISSING);
  if (own.length + missing.length !== 1) throw new SchemaError(PROVIDER, `${PROVIDER} returned a page without its parcel`);
  if ((own[0] ?? missing[0]) !== number) throw new SchemaError(PROVIDER, `${PROVIDER} answered for another number`);
  if (missing.length) throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  const rows = $('table tr').toArray().filter((element) => $(element).children('td').length);
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  const seen = new Set<string>();
  const read: CarrierEvent[] = [];
  for (const element of rows) {
    const cells = $(element).children('td');
    if (cells.length !== 2) throw new SchemaError(PROVIDER, `${PROVIDER} returned an unreadable row`);
    const local = wallClock(cells.first().text());
    const description = clean(cells.last().text(), 400);
    if (!description) continue;
    const key = JSON.stringify([local, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    const country = countryCode(COUNTRY.exec(description)?.[1] ?? '');
    const zone = country ? countryTimeZone(country) : null;
    const instant = zone ? firstOccurrence(DateTime.fromISO(local, { zone })) : null;
    const staged = oneExpressStage(description);
    read.push({
      ...(zone && instant!.toMillis() <= readAt + CLOCK_SKEW_MS
        ? { time: instant!.toISO({ suppressMilliseconds: true })!, time_zone: zone, time_zone_basis: 'place' } : {}),
      local_time: local, ...(country ? { location: country } : {}), description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    });
  }
  // The page names the parcel, so OneExpress holds it.
  if (!read.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const events = read.reverse();
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    last_update_local: latest.local_time!,
    expected_delivery: null,
    ...(stage === 'delivered' && lead?.time ? { delivered_at: lead.time } : {}),
    ...handoffOf(named($, 'button', PARTNER)[0], number),
    events,
  };
}
