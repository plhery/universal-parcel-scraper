import { load, type CheerioAPI } from '../../core/transport/html.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { amalgamatedStage } from './status.js';

export const PROVIDER = 'Amalgamated Distribution';
export const CARRIER = 'amalgamated-distribution';
export const TIMEZONE = 'Australia/Melbourne';
// The page is about 120 kB of inline styles before the scans, more with signature images.
export const AMALGAMATED_MAX_BYTES = 1024 * 1024;

// Sticker and consignment numbers: short runs of digits, letters allowed.
const NUMBER = /^(?=.*\d)[A-Z0-9]{6,20}$/;
// Bot checks and firewall refusals that could stand in for the page.
const CHALLENGE = /_cf_chl_opt|<title>\s*(?:Just a moment|Attention Required!|Access Denied)|The requested URL was rejected|Request Rejected/i;
// A CAPTCHA a person must solve. The site's pages load reCAPTCHA v3 for their
// contact form, which names it in a script but shows no widget.
const WIDGET = '.g-recaptcha, .h-captcha, .cf-turnstile';
const MAX_EVENTS = 200;

/** A number for Amalgamated Distribution's tracker: six to twenty letters and digits. */
export function normalizeAmalgamatedNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Amalgamated Distribution numbers are six to twenty letters and digits');
  return number;
}

/** The scans as the table lists them, oldest first: a wording, a day and a time on Melbourne's clock. `signers` gets who signed for each delivery. */
function scansOf($: CheerioAPI, signers: Map<CarrierEvent, string>): CarrierEvent[] {
  const rows = $('#NTtrackInfo tr').toArray().filter((row) => $(row).children('td.NTtrackHistory').length > 0);
  if (rows.length > MAX_EVENTS) throw new SchemaError(PROVIDER, 'Amalgamated Distribution returned an invalid history');
  return rows.map((row): CarrierEvent => {
    // A delivery adds the signatory and the signature after the wording, which stays without them.
    const history = $(row).children('td.NTtrackHistory').first().clone();
    const signer = clean(history.find('.NTsignedby').first().text(), 200);
    history.find('.NTsignedby, img, br').remove();
    const wording = clean(history.text(), 200);
    const day = clean($(row).children('td.NTtrackDate').first().text(), 20);
    const clock = clean($(row).children('td.NTtrackTime').first().text(), 12);
    const time = day && clock ? zonedTime(`${day} ${clock}`, 'd MMM yyyy h:mm a', TIMEZONE, { locale: 'en' })?.iso : undefined;
    if (!wording || !time) throw new SchemaError(PROVIDER, 'Amalgamated Distribution returned an invalid scan');
    const stage = amalgamatedStage(wording);
    const event: CarrierEvent = { time, description: wording, ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) };
    if (/\p{L}/u.test(signer)) signers.set(event, signer);
    return event;
  });
}

/**
 * The scans of the latest consignment under the number. The tracker lists
 * every scan under a number, oldest first: a booking or collection after a
 * delivery opens the next consignment, and the scans up to the delivery are
 * left out.
 */
function latestConsignment(scans: CarrierEvent[]): CarrierEvent[] {
  let start = 0;
  let delivery: number | null = null;
  for (const [index, scan] of scans.entries()) {
    if (scan.stage === 'delivered') {
      delivery = index;
    } else if (delivery !== null && (scan.stage === 'registered' || scan.stage === 'accepted')) {
      start = delivery + 1;
      delivery = null;
    }
  }
  return scans.slice(start);
}

/**
 * The tracker's page `online.amaldist.com.au/track/?item={number}`. Its table
 * repeats the number asked under "Tracking for", then lists the scans, oldest
 * first, each with a day, a time on Melbourne's clock, the driver's number and
 * a wording; a delivery adds the signatory and the signature. A number it
 * holds no scan for has the heading alone. The wording, the clock and the
 * signatory are read.
 */
export function parseAmalgamated(html: string, raw: string): CarrierResult {
  const number = normalizeAmalgamatedNumber(raw);
  const $ = load(html);
  $('script, style, noscript').remove();
  const info = $('#NTtrackInfo');
  if (info.length !== 1 || info.find('table.NTtrackTable').length !== 1) {
    if (CHALLENGE.test(html.slice(0, 64_000)) || $(WIDGET).length > 0) {
      throw new ChallengeError(PROVIDER, 'Amalgamated Distribution answered with a browser check');
    }
    throw new SchemaError(PROVIDER, 'Amalgamated Distribution returned an unexpected page');
  }
  const shown = clean(info.find('.NTtrackMajorHeader').first().text(), 64);
  if (!shown) throw new SchemaError(PROVIDER, 'Amalgamated Distribution returned a page without the number asked');
  if (normalizeTrackingNumber(shown) !== number) throw new IndeterminateError(PROVIDER, 'Amalgamated Distribution answered for another number');

  const signers = new Map<CarrierEvent, string>();
  const events = latestConsignment(scansOf($, signers))
    .sort((left, right) => Date.parse(left.time!) - Date.parse(right.time!))
    .reverse();
  const newest = events[0];
  if (!newest) throw new NotFoundError(PROVIDER, 'Amalgamated Distribution holds no scan for this number');
  const current = events.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? signers.get(current!) : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: current!.stage_source! } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    expected_delivery: null,
    ...(signer ? { signed_by: signer } : {}),
    timezone: TIMEZONE,
    events,
  };
}
