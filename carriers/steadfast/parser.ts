import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { steadfastLinkNumber, validateSteadfastTrackingUrl } from '../../core/catalog/urls.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, InputRequiredError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { statusMap, steadfastBadgeStage, steadfastStage } from './status.js';

export const PROVIDER = 'Steadfast Courier';
export const CARRIER = 'steadfast';
// A parcel's page is about 50 KB; a long history adds about 1 KB a row.
export const STEADFAST_MAX_BYTES = 1024 * 1024;

// A tracking code the page heads: SFR, the creation date, ST and nine hexadecimal characters, or
// eight to eleven hexadecimal characters on older consignments.
const CODE = /^(?:SFR\d{6}ST[0-9A-F]{9}|[0-9A-F]{8,11})$/;
// A firewall's, CDN's or bot check's page in place of the tracking page. Every page of the site
// loads Cloudflare's beacon from `challenge-platform`, so that alone is no check.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access denied|Request Rejected|403 Forbidden)|_cf_chl_opt|cf-turnstile|g-recaptcha/i;
const MAX_ROWS = 300;
const CLOCK = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{2}), (\d{4}) (\d{2}):(\d{2}) ([ap]m)$/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Rows that state the recipient's address, phone or cash on delivery as the sender changed them.
const CHANGES = /^(?:Note: )?Changes?\b/i;
const RIDER_NOTE = /^Rider Note:/i;
// A run of digits a phone number would show, which a rider's note may quote.
const PHONE = /\d[\d\s-]{6,}\d/;
// The hub a row names, as `received at <hub>.`, with the sorter a sorting hub adds.
const RECEIVED_AT = /^(?:Consignment has been )?received at (.{1,80}?)\.(?: By Sorter No: \d{1,4}\.)?$/i;

export interface SteadfastLink { readonly url: string; readonly number: string; readonly linkNumber: boolean }

/**
 * The page to open: the link from Steadfast's text message, checked against the tracking number.
 * The number is the link's code when the reader pasted the link alone (`linkNumber`), or a
 * tracking code the page must show.
 */
export function steadfastLink(trackingUrl: string, raw: string): SteadfastLink {
  const number = typeof raw === 'string' && raw.length <= 80 ? normalizeTrackingNumber(raw) : '';
  try {
    const url = validateSteadfastTrackingUrl(trackingUrl, number);
    const code = new URL(url).pathname.split('/')[2]!;
    return { url, number, linkNumber: steadfastLinkNumber(code) === steadfastLinkNumber(number) };
  } catch (cause) {
    throw new InvalidInputError(PROVIDER, cause instanceof Error ? cause.message : 'Invalid Steadfast tracking link');
  }
}

/** Whether a page is a block or a bot check instead of Steadfast's own. */
export function isSteadfastBlocked(html: string): boolean {
  return BLOCKED.test(html.slice(0, 64_000));
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** A row's clock, `Jul 13, 2026 07:46 pm`, as a wall clock in Dhaka, `2026-07-13T19:46`. */
function wallClock(text: string): string {
  const match = CLOCK.exec(text);
  const hour = Number(match?.[4]);
  if (!match || hour < 1 || hour > 12) return invalid('Steadfast returned a row with a time in a form it is not read in');
  const month = String(MONTHS.indexOf(match[1]!.toLowerCase()) + 1).padStart(2, '0');
  const hour24 = String((hour % 12) + (match[6]!.toLowerCase() === 'pm' ? 12 : 0)).padStart(2, '0');
  const local = `${match[3]}-${month}-${match[2]}T${hour24}:${match[5]}`;
  // Parsing in UTC checks the calendar and clock digits only; the wall clock keeps no zone.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  if (!parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm") !== local) return invalid('Steadfast returned a row with an impossible time');
  return local;
}

/**
 * The page's rows, newest first as it lists them. A row stating the sender's changes to the
 * recipient's address, phone or cash on delivery, and a rider's note that quotes a phone number,
 * are left out.
 */
function rowsOf($: ReturnType<typeof load>, timeline: ReturnType<ReturnType<typeof load>>): CarrierEvent[] {
  const items = timeline.children('li.sf-timeline__item').toArray();
  if (items.length > MAX_ROWS) return invalid('Steadfast returned too many rows');
  return items.flatMap((node) => {
    const row = $(node);
    const text = row.find('p.sf-timeline__text');
    const time = row.find('time.sf-timeline__time');
    const description = clean(text.text(), 500);
    if (text.length !== 1 || time.length !== 1 || !description) return invalid('Steadfast returned an incomplete row');
    const local = wallClock(clean(time.text(), 40));
    if (CHANGES.test(description) || (RIDER_NOTE.test(description) && PHONE.test(description))) return [];
    const classified = steadfastStage(description);
    const location = clean(RECEIVED_AT.exec(description)?.[1], 80);
    return [{
      local_time: local, description, ...(location ? { location } : {}),
      ...(classified ? { stage: classified.stage, stage_source: classified.source } : {}),
    }];
  });
}

/** One of the page's cards by its title, such as `Recipient`. */
function cardOf($: ReturnType<typeof load>, title: string) {
  return $('main section.sf-card').filter((_index, card) => clean($(card).find('h2.sf-card-title').first().text(), 60) === title).first();
}

/**
 * The cards under the rows: the recipient's name and address, the sender, the weight, and the rider the parcel is
 * assigned to, once it has been out for delivery to the recipient.
 */
function peopleOf($: ReturnType<typeof load>, stage: Stage | undefined, events: readonly CarrierEvent[]): Partial<CarrierResult> {
  const recipient = (label: string, max: number) => {
    const written = clean(cardOf($, 'Recipient').find('dt').filter((_index, term) => clean($(term).text(), 40) === label).first().next('dd').text(), max);
    return written.includes('*') ? '' : written;
  };
  const [name, address] = [recipient('Name', 120), recipient('Address', 300)];
  const sender = clean(cardOf($, 'Sender').find('p span').first().text(), 120);
  const onRound = stage !== 'returned' && events.some((event) => event.stage === 'out_for_delivery' || event.stage === 'delivered');
  const assigned = cardOf($, 'Assigned to');
  const [rider, phone] = onRound ? [clean(assigned.find('.sf-person__name').text(), 80), clean(assigned.find('.sf-person__meta').text(), 40)] : ['', ''];
  const weight = $('main .sf-tracking__facts li').filter((_index, fact) => clean($(fact).find('span').text(), 40) === 'Weight').first().find('b').text();
  const kilograms = Number(/^(\d{1,4}(?:\.\d+)?) kg$/i.exec(clean(weight, 20))?.[1] ?? 0);
  return {
    ...(sender ? { sender_name: sender } : {}),
    ...(name ? { receiver_name: name } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(rider ? { courier_name: rider, ...(/^\+?\d[\d -]{6,}$/.test(phone) ? { courier_phone: phone } : {}) } : {}),
    ...(kilograms > 0 ? { weight_kg: kilograms } : {}),
  };
}

/**
 * The parcel's page at `steadfast.com.bd/tl/<code>`: its tracking code, a badge with its state and
 * its rows, newest first, on Dhaka's wall clock, then the recipient, the rider and the
 * sender. The recipient's phone, the invoice and the cash to collect are never read. `link.linkNumber` says the number is the link's
 * own code, so the page may head any tracking code; otherwise it must head the number.
 */
export function parseSteadfastPage(html: string, status: number, link: SteadfastLink): CarrierResult {
  const $ = load(html);
  const head = $('main .sf-tracking__head');
  if (head.length === 0) {
    const notice = clean($('main .sf-status-page h1').first().text(), 120);
    if (status === 404 && notice === 'This link is not available') throw new NotFoundError(PROVIDER, 'Steadfast has no parcel under this link, or the link expired');
    if (isSteadfastBlocked(html)) throw new ChallengeError(PROVIDER, 'Steadfast answered with a browser check', { status });
    return invalid('Steadfast returned a page without the parcel');
  }
  const code = clean(head.find('h1.sf-tracking__id').text(), 40).toUpperCase();
  if (head.length !== 1 || !CODE.test(code)) return invalid('Steadfast returned a page without its tracking code');
  if (!link.linkNumber && code !== link.number) {
    throw new InputRequiredError(PROVIDER, 'trackingUrl', 'The Steadfast link opens another parcel', { reason: 'tracking_url_mismatch' });
  }
  const badge = head.find('.sf-badge');
  const label = clean(badge.clone().children().remove().end().text(), 60);
  if (badge.length !== 1 || !label) return invalid('Steadfast returned a page without its state');
  const timeline = $('main ol.sf-timeline');
  if (timeline.length > 1) return invalid('Steadfast returned more than one timeline');
  const events = timeline.length ? rowsOf($, timeline) : [];
  const badgeStage = steadfastBadgeStage(label);
  const lead = leadingScan(events, statusMap);
  const stage = (lead?.stage as Stage | undefined) ?? (events.some((event) => event.stage) ? undefined : badgeStage);
  const newest = events[0];
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest?.description ?? label,
    last_update: null,
    ...(newest ? { last_update_local: newest.local_time! } : { summary_only: true }),
    expected_delivery: null,
    // A link's code stands for the number; the page heads Steadfast's own tracking code.
    ...(code !== link.number ? { canonical_tracking_number: code } : {}),
    ...peopleOf($, stage, events),
    events,
  };
}
