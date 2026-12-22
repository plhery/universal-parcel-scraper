import { load } from '../../core/transport/html.js';
import { normalizeTrackingNumber } from '../../core/detection/normalize.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { hasPrivateDeliveryDetails, holdsCollectionCode, languageStageStatus } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { SIGNER, apgEcommerceStage } from './status.js';

export const PROVIDER = 'APG eCommerce Solutions';
export const APG_MAX_BYTES = 1024 * 1024;
const TRACKER = 'https://apgecommerce.com/track-result/';
const BLOCKED = /_cf_chl_opt|<title>\s*(?:Just a moment|Attention Required|Access Denied)|verify (?:that )?you are human/i;
// A scan's clock as the timeline prints it: "01/09/26 · 07:01 GMT".
const STAMP = /^(\d{2}\/\d{2}\/\d{2}) [·•] ((?:[01]\d|2[0-3]):[0-5]\d GMT)$/;
const NOT_FOUND = /^We couldn.t find that reference$/i;
const FAILED = /^Something went wrong\b/i;

export function normalizeApgReference(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!/^[A-Z0-9]{5,40}$/.test(number)) throw new InvalidInputError(PROVIDER, 'APG needs a shipment reference');
  if (!/^\d{14}$/.test(number)) {
    throw new NoHistoryError(PROVIDER, 'APG guest history supports its fourteen-digit tracking reference', { reason: 'unsupported_reference' });
  }
  return number;
}

export function apgTrackingUrl(number: string): string {
  return TRACKER + '?' + new URLSearchParams({ track_sequenceNo: number }).toString();
}

function timestamp(date: string, time: string): string {
  const parts = /^(\d{2})\/(\d{2})\/(\d{2})$/.exec(date);
  const day = parts && calendarDay(2000 + Number(parts[3]), Number(parts[2]), Number(parts[1]));
  const clock = /^((?:[01]\d|2[0-3]):[0-5]\d) GMT$/.exec(time);
  if (!day || !clock) throw new SchemaError(PROVIDER, 'APG returned an unsupported scan clock');
  return `${day}T${clock[1]}:00Z`;
}

/**
 * The result page's timeline for one reference: the heading repeats the
 * reference beside a status chip, and each scan gives APG's wording, a
 * country code and a GMT clock, newest first. A notice that the reference
 * matches nothing is the missing parcel only when it repeats the reference.
 */
export function parseApgHistory(html: string, number: string): CarrierResult {
  if (new TextEncoder().encode(html).byteLength > APG_MAX_BYTES) throw new SchemaError(PROVIDER, 'APG returned an oversized tracking page');
  if (BLOCKED.test(html)) throw new ChallengeError(PROVIDER, 'APG returned browser verification');
  const $ = load(html);
  const stack = $('.apg-track-results > .apg-track-stack');
  const results = stack.children('article.apg-track-result');
  const notice = stack.children('.apg-track-error');
  if (stack.length !== 1 || results.length + notice.length !== 1 || !/APG\s+eCommerce/i.test($('title').text())) {
    throw new SchemaError(PROVIDER, 'APG returned no unique tracking result');
  }
  if (notice.length) {
    const said = clean(notice.children('h1').text());
    const reference = notice.find('.apg-track-ref');
    if (NOT_FOUND.test(said) && reference.length === 1) {
      if (clean(reference.text()) !== number) throw new SchemaError(PROVIDER, 'APG answered for another reference');
      throw new NotFoundError(PROVIDER);
    }
    if (FAILED.test(said)) throw new IndeterminateError(PROVIDER, 'APG could not answer for the reference');
    throw new SchemaError(PROVIDER, 'APG returned an unknown notice');
  }
  const heading = results.find('.apg-track-status h1');
  const reference = clean(heading.contents().filter((_, node) => node.nodeType === 3).text());
  if (heading.length !== 1 || reference !== number) throw new SchemaError(PROVIDER, 'APG returned a result for another reference');

  const history = results.children('section.apg-track-history');
  const rows = history.find('.apg-track-tl > .apg-track-tl-item').toArray();
  if (history.length !== 1 || rows.length > 500) throw new SchemaError(PROVIDER, 'APG changed its scan timeline');
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  let omitted = false;
  for (const row of rows) {
    const body = $(row).children('.apg-track-tl-body');
    const said = body.children('h3'), place = body.children('p'), clock = body.children('time');
    if (body.length !== 1 || said.length !== 1 || clock.length !== 1 || place.length > 1) {
      throw new SchemaError(PROVIDER, 'APG returned an invalid scan row');
    }
    const description = clean(said.text()), location = clean(place.text());
    const stamp = STAMP.exec(clean(clock.text()));
    if (!stamp) throw new SchemaError(PROVIDER, 'APG returned an unsupported scan clock');
    const scanTime = timestamp(stamp[1]!, stamp[2]!);
    // A wording with markup, a link, an email address or a code costs only its own row, and a
    // place that is not a country code only that place.
    if (!description || description.length > 140 || /[@<>]|https?:/i.test(description) || holdsCollectionCode(description)) {
      omitted = true;
      continue;
    }
    const country = /^[A-Z]{2}$/.test(location) ? location : '';
    const stage = apgEcommerceStage(description);
    const scan = { time: scanTime, description, ...(country ? { location: country } : {}),
      ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
    const key = JSON.stringify(scan);
    if (!seen.has(key)) { seen.add(key); events.push(scan); }
  }
  if (!events.length && omitted) throw new SchemaError(PROVIDER, 'APG returned no readable scan');
  if (!events.length) throw new NoHistoryError(PROVIDER, 'APG returned a bound result without scans');
  // The count above the timeline, when it names more scans than the page lists.
  const counted = /^(\d{1,4}) events?$/i.exec(clean(history.find('.apg-track-count').text()));
  const shortened = !!counted && Number(counted[1]) > rows.length;
  // The box beside the status: the delivery's clock once delivered, else what may be an estimate the adapter does not read.
  const box = results.find('.apg-track-status .apg-track-eta').children().toArray();
  const boxed = clean(box.map((part) => $(part).text()).join(' '), 200);
  events.sort((a, b) => b.time!.localeCompare(a.time!));
  const latest = events[0]!;
  // Words that give no stage but name a door, a number or a person, such as "Left at door 12B", leave
  // the stage to the scan before them.
  const deciding = events.find(({ stage, description }) => stage || !/\d/.test(description!) && !hasPrivateDeliveryDetails(description!));
  const stage = apgEcommerceStage((deciding ?? latest).description!);
  const signer = stage === 'delivered' ? events.map((event) => SIGNER.exec(event.description!)?.[1]).find(Boolean) : undefined;
  return { status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    ...(signer ? { signed_by: signer } : {}),
    last_update: latest.time!, last_status_text: latest.description!, expected_delivery: null,
    ...unreadEstimates({ 'apg-track-eta': /^Delivered on\b/i.test(boxed) ? null : boxed }),
    events: events.slice(0, 100), ...(events.length > 100 || omitted || shortened ? { history_truncated: true } : {}) };
}
