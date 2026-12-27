import { load } from '../../core/transport/html.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { dayStands } from '../../core/result/window.js';
import type { Stage } from '../../core/status/index.js';
import { zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { dhlEcommerceUkStage, statusForStage } from './status.js';

const PROVIDER = 'DHL eCommerce UK';
const ZONE = 'Europe/London';
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
const PANEL = '#MainContent_psTrackMyParcel_';
// "Signed for by A N Other on Friday 03rd April 2026 at 18:19", under a delivered shipment's headline.
const SIGNED = /^Signed for by (.{1,120}?) on (?:[A-Z][a-z]+ )?\d{1,2}(?:st|nd|rd|th) [A-Z][a-z]+ \d{4}\b/;
// A status in the name's place names nobody.
const NO_SIGNER = /^delivered$/i;
// "Left in a safe place: By The Example Gate", in the signer's place under the headline.
const LEFT = /^Left in a safe place: \S.{0,150}$/i;
// The scans after which a day that has passed no longer stands: a failed visit, a wait at a ServicePoint, a problem.
const ENDS: ReadonlySet<string | undefined> = new Set(['failed_attempt', 'ready_for_pickup', 'exception']);
const NOT_FOUND = 'We are unable to find a match for the shipment number you have entered.';

/** A fourteen-digit shipment number, or the nine-digit return number that starts with 9. */
export function normalizeDhlEcommerceUkNumber(raw: string): string {
  const number = raw.trim().replace(/[\s.-]/g, '');
  if (!/^(?:\d{14}|9\d{8})$/.test(number)) {
    throw new InvalidInputError(PROVIDER, 'DHL eCommerce UK tracking requires a fourteen-digit shipment number');
  }
  return number;
}

/** `06th October 2026`, with an optional weekday in front. */
function day(text: string): string | undefined {
  const match = /(\d{1,2})(?:st|nd|rd|th) ([A-Z][a-z]+) (\d{4})$/.exec(text);
  return match ? zonedTime(`${match[1]!.padStart(2, '0')} ${match[2]} ${match[3]}`, 'dd MMMM yyyy', ZONE, { locale: 'en' })?.iso.slice(0, 10) : undefined;
}

/** Whether a text names a number other than the one asked for. */
const namesAnother = (text: string, number: string) => (text.match(/\d{7,}/g) ?? []).some((named) => named !== number);

/** A sentence names the number asked for, once or more, or no number at all; it is kept without it. */
function sentence(text: string, number: string): string | undefined {
  if (namesAnother(text, number)) return undefined;
  return clean(text.replaceAll(number, ' ').replace(/\s+/g, ' '), 200) || undefined;
}

export function parseDhlEcommerceUk(html: string, rawNumber: string): CarrierResult {
  const number = normalizeDhlEcommerceUkNumber(rawNumber);
  const $ = load(html);
  const notice = $(`${PANEL}ctl01`);
  const status = $(`${PANEL}divStatus`);
  // Without the tracker's own notice element the page is something else: a block or a redesign.
  if (notice.length !== 1) throw new IndeterminateError(PROVIDER, 'DHL eCommerce UK did not return its tracking page');
  if (!status.length) {
    const hidden = /display\s*:\s*none/i.test(notice.attr('style') ?? '');
    if (!hidden && clean(notice.text(), 600).startsWith(NOT_FOUND)) throw new NotFoundError(PROVIDER);
    // The page comes back empty when it did not look the number up.
    throw new IndeterminateError(PROVIDER, 'DHL eCommerce UK returned no answer for the shipment');
  }
  const headline = clean(status.find('h3').first().text(), 300);
  // Each refusal says which test failed, without the page's words, so a host's log tells them apart.
  if (status.length !== 1) throw new SchemaError(PROVIDER, `DHL eCommerce UK returned ${status.length} status panels`);
  if (namesAnother(headline, number)) throw new SchemaError(PROVIDER, 'DHL eCommerce UK returned a different shipment');
  // The photo panel reuses the journey's layout; only the block under this heading is the history.
  const journey = $('div.parcel-journey').filter((_, node) => clean($(node).find('h4').first().text(), 60) === "Your parcel's journey");
  if (journey.length !== 1) throw new SchemaError(PROVIDER, 'DHL eCommerce UK returned no parcel journey');
  const rows = journey.find('table tr');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'DHL eCommerce UK returned too many scans');
  const header = rows.first().children('td, th').map((_, node) => clean($(node).text(), 20)).get();
  if (header.join('|') !== 'Date|Time|Message') throw new SchemaError(PROVIDER, 'DHL eCommerce UK tracking columns changed');
  // The headline names the shipment, at its start or after an apology ("We're sorry but we haven't been able to deliver
  // your shipment … as our driver …"). It can also be a sentence naming none ("Your ServicePoint was closed") or empty,
  // on a shipment part delivered: a scan then has to name it.
  const names = (text: string) => text.toLowerCase().includes(`your shipment ${number} `);
  let named = names(headline);
  const events: (CarrierEvent & { stage?: Stage })[] = [];
  for (const row of rows.slice(1).toArray()) {
    const cells = $(row).children('td');
    if (cells.length !== 3) throw new SchemaError(PROVIDER, 'DHL eCommerce UK returned an invalid scan');
    const message = clean(cells.eq(2).text(), 400);
    // A dated row with an empty message says nothing and is left out.
    if (!message) continue;
    const description = sentence(message, number);
    if (!description) throw new SchemaError(PROVIDER, 'DHL eCommerce UK returned an invalid scan');
    named ||= names(message);
    const date = day(clean(cells.eq(0).text(), 40));
    const clock = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clean(cells.eq(1).text(), 10));
    // The network runs in one zone, so a row's clock is a British one.
    const time = date && clock ? zonedTime(`${date} ${clock[0]}`, 'yyyy-MM-dd HH:mm', ZONE)?.iso : undefined;
    const stage = dhlEcommerceUkStage(description);
    events.push({ description, ...(time ? { time } : {}), ...(stage ? { stage, stage_source: 'carrier_map' } : {}) });
  }
  if (!events.length) throw new IndeterminateError(PROVIDER, 'DHL eCommerce UK returned no parcel history');
  if (!named) throw new SchemaError(PROVIDER, 'DHL eCommerce UK named the shipment neither in its headline nor in a scan');
  // "Collected" at the minute of the sender's collection repeats that collection; the recipient's comes days later.
  const pickedUp = new Set(events.filter((event) => event.time && event.description === 'Your shipment has been collected').map((event) => event.time));
  for (const event of events) {
    if (event.description === 'Collected' && pickedUp.has(event.time)) Object.assign(event, { stage: 'accepted', stage_source: 'none' });
  }
  // Rows are newest first. A depot scan can follow a delivery scan, and the
  // page then shows the parcel at the depot again, so the newest row decides.
  const latest = events[0]!;
  // A refused shipment goes back through the depot, and only the headline says
  // it is returning to the sender.
  const returned = /\bhas now been returned to the sender\b/i.test(headline);
  const stage = returned ? 'returned' : latest.stage;
  const secondary = clean($(`${PANEL}LO_02_pnlSecondaryDesc`).text(), 200);
  // "Your shipment 1… (1 parcel expected) is due …", when it goes to a ServicePoint.
  const due = /^Your shipment (?:\d{9,14} (?:\(\d+ parcels? expected\) )?)?is due to be delivered (?:to your ServicePoint )?on (.+)$/.exec(secondary)?.[1];
  const signer = stage === 'delivered' ? SIGNED.exec(secondary)?.[1]?.trim() ?? '' : '';
  const left = stage === 'delivered' && LEFT.test(secondary) ? secondary : '';
  const planned = due ? day(due) : undefined;
  return {
    status: stage ? statusForStage(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    last_status_text: (returned && sentence(headline, number)) || (latest.description ?? null),
    last_update: latest.time ?? null,
    // The page can keep a planned day once it has passed: the shipment is late.
    expected_delivery: planned && stage !== 'delivered' && stage !== 'returned' && dayStands(planned, events, ({ time }) => time, (event) => ENDS.has(event.stage)) ? planned : null,
    ...(stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(signer && !NO_SIGNER.test(signer) ? { signed_by: signer } : {}),
    ...(left ? { delivery_note: left } : {}),
    events: events.slice(0, MAX_EVENTS),
  };
}
