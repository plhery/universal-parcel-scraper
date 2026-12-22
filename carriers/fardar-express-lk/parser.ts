/**
 * Fardar Express Domestic's tracking box. The home page posts the number to `track.php` and shows
 * the HTML it returns in a pop-up: the tracking id, the parcel's current status, the branch that
 * holds it and the instant of that update, as "Last Update : 2026-06-18 15:48:42". There is no
 * history. A number it does not hold gets "Parcel not found in our system".
 */
import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { fardarStage } from './status.js';

export const PROVIDER = 'Fardar Express Domestic';
export const FARDAR_MAX_BYTES = 256 * 1024;
// Tracking ids seen are a letter prefix and seven digits, or eight digits. The box takes any text,
// so this keeps a margin around those shapes.
const NUMBER = /^[A-Z]{0,4}\d{6,12}$/;
const ZONE = 'Asia/Colombo';
const TRACKING_ID = /^Tracking ID\s*:\s*(\S+)$/i;
const LAST_UPDATE = /^Last Update\s*:\s*(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/i;
const MISSING = /Parcel not found in our system/i;
// Bot checks and block pages a CDN or firewall could put in place of the fragment.
const BLOCKED = /_cf_chl_opt|cf-turnstile|g-recaptcha|h-captcha|_Incapsula_Resource|AwsWafIntegration|awswaf\.com|<title>\s*(?:Just a moment|Attention Required|Access Denied|403 Forbidden)/i;

/** A Fardar Express Domestic tracking id in upper case, without spaces or separators. */
export function normalizeFardarNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) {
    throw new InvalidInputError(PROVIDER, `${PROVIDER} tracking ids are six to twelve digits, after up to four letters`);
  }
  return number;
}

function invalid(message: string): never {
  throw new SchemaError(PROVIDER, message);
}

/**
 * The update's instant. Fardar Express Domestic delivers only in Sri Lanka, whose one zone keeps
 * no daylight saving, so the clock is read as Colombo time.
 */
function updateTime(text: string): string {
  const parts = LAST_UPDATE.exec(text);
  if (!parts) invalid(`${PROVIDER} returned an invalid update time`);
  const wall = `${parts[1]}T${parts[2]}`;
  const zoned = firstOccurrence(DateTime.fromISO(wall, { zone: ZONE }));
  // A date Luxon would roll over does not read back unchanged.
  if (!zoned.isValid || zoned.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== wall) invalid(`${PROVIDER} returned an invalid update time`);
  return zoned.toISO({ suppressMilliseconds: true });
}

/** The parcel's current status, read from the tracking box's reply for the whole tracking id. */
export function parseFardar(body: string, raw: string): CarrierResult {
  const number = normalizeFardarNumber(raw);
  const $ = load(body);
  const card = $('.card-body');
  if (!card.length) {
    if (MISSING.test(clean($.root().text(), 20_000))) throw new NotFoundError(PROVIDER);
    if (BLOCKED.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a block page`);
    invalid(`${PROVIDER} returned a reply without its parcel`);
  }
  if (card.length !== 1) invalid(`${PROVIDER} returned more than one parcel`);
  const shown = TRACKING_ID.exec(clean(card.find('h4').first().text(), 80));
  if (!shown) invalid(`${PROVIDER} returned a parcel without its tracking id`);
  if (normalizeTrackingNumber(shown[1]!) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);

  const description = clean(card.find('p.fs-25').first().text(), 200);
  if (!description) invalid(`${PROVIDER} returned a parcel without its status`);
  const branch = clean(card.find('a').first().text(), 120);
  const update = card.find('p').toArray().map((line) => clean($(line).text(), 80)).find((line) => LAST_UPDATE.test(line));
  if (!update) invalid(`${PROVIDER} returned a parcel without its update time`);
  const time = updateTime(update);

  const staged = fardarStage(description);
  const event: CarrierEvent = {
    time, description,
    ...(branch ? { location: branch } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  return {
    status: staged ? languageStageStatus(staged.stage) : 'unknown',
    ...(staged ? { current_stage: staged.stage, current_stage_source: staged.source } : {}),
    last_status_text: description,
    last_update: time,
    expected_delivery: null,
    ...(staged?.stage === 'delivered' ? { delivered_at: time } : {}),
    events: [event],
  };
}
