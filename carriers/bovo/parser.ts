import { load, type CheerioAPI } from '../../core/transport/html.js';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { normalizeTrackingNumber, parseTrackingInput } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { bovoStage, statusMap } from './status.js';

export const PROVIDER = 'Bovo';
export const CARRIER = 'bovo';
// A page with seven movements is about 25 kB, most of it styles and icons.
export const BOVO_MAX_BYTES = 512 * 1024;

// The tracker's form takes 5 to 40 letters, digits, dots, dashes and underscores; Bovo's own numbers are digits.
const NUMBER = /^[A-Z0-9]{5,40}$/;
const REFERENCE = /^[A-Z0-9]{4,40}$/;
const NUMBER_LABEL = 'Gönderi Numarası:';
const RECIPIENT_LABEL = 'Alıcı:';
const SENDER_LABEL = 'Gönderici:';
const PARTNER_LINK = 'Taşıyıcının Sitesine Git';
// The page's notice for a number it does not know, under the number asked.
const NOT_FOUND = /^Böyle bir gönderi numarası bulunmamaktadır\./;
// Firewall and bot-check pages that could stand in for the tracker's own. Every page of the
// tracker carries Cloudflare's background script from /cdn-cgi/challenge-platform/, so that
// path alone is no challenge.
const BLOCK = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected)|_cf_chl_opt|cf-turnstile|cf-browser-verification/i;
// The movements the page's script renders, newest first, and the shipment it asks the courier line about.
const MOVES = /\bconst movesData = \[([\s\S]*?)\];/g;
const MOVE = /\{\s*title:\s*"([^"]*)",\s*date:\s*"([^"]*)",\s*time:\s*"([^"]*)"\s*\}\s*,?/g;
const ORDER_ID = /\bconst orderId = "([^"]*)";/g;
// 'Gönderiniz şu kişiye teslim edildi: "a***** b*****"': the delivery, with whoever took the parcel.
const TAKER = /teslim edildi\s*:\s*"([^"]*)"/u;
const MAX_ROWS = 500;

/** A number for Bovo's tracker; anything else is not one its form takes. */
export function normalizeBovoNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Bovo tracks shipments by 5 to 40 letters and digits');
  return number;
}

/** A firewall or bot-check page in place of the tracker's own. */
export function isBovoBlocked(html: string): boolean {
  return BLOCK.test(html.slice(0, 64_000));
}

const invalid = (message: string): never => { throw new SchemaError(PROVIDER, message); };

/** A movement's date and minute as one wall clock. The page gives no zone. */
function wallClock(date: string, time: string): string {
  const day = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(date);
  const clock = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  const iso = day && clock && Number(day[3]) >= 2000 ? calendarDay(Number(day[3]), Number(day[2]), Number(day[1])) : null;
  if (!iso || !clock) return invalid('Bovo returned an invalid movement time');
  return `${iso}T${clock[1]}:${clock[2]}:00`;
}

/** The number in the page's header, as the page prints it. */
function printedNumber($: CheerioAPI): string {
  const labels = $('div').filter((_, element) => $(element).children().length === 0 && clean($(element).text(), 60) === NUMBER_LABEL);
  if (labels.length !== 1) return invalid('Bovo returned an unexpected page');
  return normalizeTrackingNumber(clean(labels.next('div').text(), 64));
}

/** The shop that sent the parcel or the recipient, masked as the page prints them, or ''. */
function party($: CheerioAPI, heading: string): string {
  const label = $('span').filter((_, element) => clean($(element).text(), 40) === heading).first();
  const name = clean(label.next('span').text(), 120);
  return /\p{L}/u.test(name) ? name : '';
}

/**
 * The partner Bovo handed the parcel to and its number there, when the page's link to the
 * partner's tracking is one catalog carrier's and opens a number of its own. Aras's link
 * carries Bovo's number under Bovo's customer account at Aras rather than an Aras number, so
 * it names no partner. The link is never followed.
 */
function handoff($: CheerioAPI, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const links = new Set($('a').filter((_, element) => clean($(element).text(), 80) === PARTNER_LINK)
    .map((_, element) => clean($(element).attr('href') ?? '', 500)).get());
  if (links.size !== 1) return {};
  const [link] = [...links] as [string];
  const partner = /^https:\/\//i.test(link) ? carrierIdFromPartner('', link) : undefined;
  if (!partner || partner === CARRIER) return {};
  const linked = parseTrackingInput(link);
  const reference = linked.source === 'link' && linked.carrier === partner ? normalizeTrackingNumber(linked.trackingNumber) : '';
  if (!REFERENCE.test(reference) || reference === number) return {};
  return { delivery_carrier: partner, delivery_tracking_number: reference };
}

/** The page's movements, decoded, with their wall clocks, in the page's order. */
function movements(html: string): { local: string; description: string }[] {
  const lists = [...html.matchAll(MOVES)];
  if (lists.length !== 1) return invalid('Bovo returned an unexpected page');
  const body = lists[0]![1]!;
  const rows = [...body.matchAll(MOVE)];
  if (body.replace(MOVE, '').trim() !== '') return invalid('Bovo history layout changed');
  if (rows.length > MAX_ROWS) return invalid('Bovo returned an oversized history');
  return rows.map(([, title, date, time]) => {
    // The page's script decodes each title's entities before it shows it.
    const description = clean(load(title!, null, false).root().text(), 300);
    if (!description) return invalid('Bovo returned a movement without a title');
    return { local: wallClock(date!, time!), description };
  });
}

/**
 * The page Bovo's tracker shows at `/kargo-takip?tracking_number={number}`: the number in
 * its header, the sender, the recipient's masked name, the partner's logo and a link to the
 * partner's tracking, and a script whose `movesData` holds the movements, newest first, each
 * a title, a date and a minute. A number the tracker does not know gets the header and a
 * notice instead.
 *
 * The header must name the whole number asked, and so must the script's `orderId`.
 */
export function parseBovo(html: string, raw: string): CarrierResult {
  const number = normalizeBovoNumber(raw);
  if (isBovoBlocked(html)) throw new ChallengeError(PROVIDER, 'Bovo answered with a browser check');
  const $ = load(html);
  const printed = printedNumber($);
  if (!NUMBER.test(printed)) return invalid('Bovo did not name the shipment');
  if (printed !== number) throw new IndeterminateError(PROVIDER, 'Bovo answered for another shipment');
  if (!/\bconst movesData = \[/.test(html)) {
    const notices = $('p').filter((_, element) => NOT_FOUND.test(clean($(element).text(), 200)));
    if (notices.length === 1) throw new NotFoundError(PROVIDER, 'Bovo has no shipment under this number');
    return invalid('Bovo returned an unexpected page');
  }
  const ids = [...html.matchAll(ORDER_ID)].map(([, id]) => normalizeTrackingNumber(id!));
  if (ids.some((id) => id !== number)) throw new IndeterminateError(PROVIDER, 'Bovo answered for another shipment');

  const facts = handoff($, number);
  const sender = party($, SENDER_LABEL);
  const receiver = party($, RECIPIENT_LABEL);
  const seen = new Set<string>();
  const scans: { local: string; index: number; event: CarrierEvent }[] = [];
  movements(html).forEach(({ local, description }, index) => {
    // A movement the page lists twice is kept once.
    const identity = JSON.stringify([local, description]);
    if (seen.has(identity)) return;
    seen.add(identity);
    const staged = bovoStage(description);
    scans.push({ local, index, event: {
      local_time: local,
      description,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    } });
  });
  if (!scans.length) {
    throw new NoHistoryError(PROVIDER, 'Bovo lists the shipment without movements', { reason: 'listed',
      deliveryCarrier: facts.delivery_carrier, deliveryTrackingNumber: facts.delivery_tracking_number });
  }
  // Newest first; equal clocks keep the page's order.
  scans.sort((left, right) => right.local.localeCompare(left.local) || left.index - right.index);
  const events = scans.map(({ event }) => event);

  const newest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  const taker = stage === 'delivered' ? TAKER.exec(lead?.description ?? '')?.[1]?.trim() ?? '' : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    ...facts,
    ...(sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}),
    ...(/\p{L}/u.test(taker) ? { signed_by: taker } : {}),
    events,
  };
}
