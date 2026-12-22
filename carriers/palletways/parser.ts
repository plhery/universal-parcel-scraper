import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { palletwaysStage } from './status.js';

export const PROVIDER = 'Palletways';
// The tracking page is about 10 kB.
export const PALLETWAYS_MAX_BYTES = 256 * 1024;
// The tracking page's field takes eleven digits.
const NUMBER = /^\d{11}$/;
// The kinds of job whose journey ends at the recipient's: a sender's own delivery, and one collected from someone else for
// whoever booked it.
const DELIVERIES: readonly string[] = ['delivery', 'third party'];
const NOT_FOUND = 'Consignment not found';
// The number of pallets, then the consignment's weight.
const UNITS = /^Units:\s*\d{1,4}\s*·\s*(\d{1,6}(?:\.\d{1,3})?)\s*kg$/i;
const MAX_EVENTS = 200;
// Bot checks a firewall could put in place of the page.
const BLOCKED = /<title>\s*(?:Access Denied|Attention Required|Just a moment)|_cf_chl_opt|cf-turnstile|g-recaptcha|h-captcha/i;

/** A Palletways tracking ID, eleven digits; anything else is not one Palletways issues. */
export function normalizePalletwaysNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Palletways tracking IDs are eleven digits');
  return number;
}

/** The consignment's weight, after its number of pallets in the units line. */
function weightOf(text: string): number | null {
  const weight = Number(UNITS.exec(text)?.[1] ?? 0);
  return weight > 0 ? weight : null;
}

/** The journey, newest first as the page lists it: each scan's wording, its depot or hub, and its time at the offset the page states. */
function journey($: CheerioAPI, items: Cheerio<AnyNode>, staged: boolean): CarrierEvent[] {
  if (items.length > MAX_EVENTS) throw new SchemaError(PROVIDER, 'Palletways returned too many journey scans');
  return items.map((_, item) => {
    const row = $(item);
    const description = clean(row.find('.timeline__title').text(), 120);
    const at = explicitOffsetTime(row.find('time.timeline__time').attr('datetime'));
    if (!description || !at) throw new SchemaError(PROVIDER, 'Palletways returned a journey scan without its wording or time');
    const location = clean(row.find('.timeline__place').text(), 120);
    const stage = staged ? palletwaysStage(description) : null;
    return { time: at.iso, ...(location ? { location } : {}), description,
      ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) } satisfies CarrierEvent;
  }).get();
}

/** The consignment's status, bound to its whole tracking ID, with its journey. */
function consignment($: CheerioAPI, number: string): CarrierResult {
  const section = $('section.card.status');
  if (section.length > 1) throw new IndeterminateError(PROVIDER, 'Palletways answered with several consignments');
  const id = clean(section.find('.status__eyebrow strong').text(), 40);
  if (!id) throw new SchemaError(PROVIDER, 'Palletways returned a consignment without its tracking ID');
  if (normalizeTrackingNumber(id) !== number) throw new IndeterminateError(PROVIDER, 'Palletways answered for another consignment');
  const status = clean(section.find('.status__title').text(), 80);
  if (!status) throw new SchemaError(PROVIDER, 'Palletways returned a consignment without its status');
  const meta = section.find('.status__meta > span').map((_, span) => clean($(span).text(), 80)).get();
  // The kind of job is the one line without a label, "Delivery"; the shipper's consignment number is not kept.
  const job = meta.filter((line) => !line.includes(':'));
  if (job.length !== 1) throw new SchemaError(PROVIDER, 'Palletways returned a consignment without its kind of job');
  // What the wordings of another kind of job mean is not known.
  const delivery = DELIVERIES.includes(job[0]!.toLowerCase());
  const events = journey($, $('ol.timeline > li.timeline__item'), delivery);
  const titled = delivery ? palletwaysStage(status) : null;
  const newest = events[0];
  const stage = (titled?.stage ?? newest?.stage) as Stage | undefined;
  const source = titled?.source ?? newest?.stage_source;
  const delivered = stage === 'delivered' ? events.find((event) => event.stage === 'delivered')?.time : undefined;
  const weight = weightOf(meta.find((line) => line.startsWith('Units:')) ?? '');
  // The day the delivery is booked for reads "Today" or the like, on a clock the page does not state, so it is not kept.
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && source ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: status,
    last_update: newest?.time ?? null,
    ...(delivered ? { delivered_at: delivered } : {}),
    ...(weight ? { weight_kg: weight } : {}),
    events,
  };
}

/**
 * The tracking page for one tracking ID: the consignment's status and journey, or a notice. The notice for an unknown
 * ID does not repeat the ID.
 */
export function parsePalletways(html: string, rawNumber: string): CarrierResult {
  const number = normalizePalletwaysNumber(rawNumber);
  const $ = load(html);
  if ($('section.card.status').length) return consignment($, number);
  const notice = $('.alert .alert__title');
  if (notice.length) {
    if (clean(notice.text(), 80) === NOT_FOUND) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'Palletways answered with another notice');
  }
  if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'Palletways refused the tracking page');
  throw new SchemaError(PROVIDER, 'Palletways did not return a tracking page');
}
