/**
 * J&T Express Malaysia's tracker answers a lookup with a piece of its page: one card per waybill, whose header holds the
 * waybill and whose body lists the scans under their days, newest first. A scan has its clock, a label, its site in
 * brackets and a sentence.
 */
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields, type NamedCourier } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { load } from '../../core/transport/html.js';
import { clean } from '../../core/transport/index.js';
import { jtMyStage } from './status.js';

export const PROVIDER = 'J&T Express Malaysia';
export const CARRIER = 'j-and-t-my';
/** Malaysia keeps one clock, its two halves included, and has no summer time. */
export const JT_MY_ZONE = 'Asia/Kuala_Lumpur';
const JT_MY_OFFSET = '+08:00';

const MAX_SCANS = 300;
const NOT_FOUND = /\binformation not found\b/i;
const DAY = /^(\d{4})-(\d{2})-(\d{2})\b/;
const CLOCK = /^(0?[1-9]|1[0-2]):([0-5]\d) ?([AP])M$/i;
// "… by 【NAME : ******1234】": the courier of the round, their phone masked.
const COURIER = /\s+by\s*【\s*([^【】:：]{2,80}?)\s*(?:[:：]\s*([^【】]{0,40}?)\s*)?】/u;
const PHONE = /^\+?\d[\d -]{6,16}\d$/;

/** A waybill, or another number of letters and digits a reader names J&T Malaysia for. */
export function normalizeJtMyNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!/^[A-Z0-9]{8,30}$/.test(number) || !/\d{4}/.test(number)) {
    throw new InvalidInputError(PROVIDER, `${PROVIDER} waybills are letters and digits, twelve or fifteen digits as a rule`);
  }
  return number;
}

function wallClock(day: string, time: string): string {
  const date = DAY.exec(day), clock = CLOCK.exec(time);
  const calendar = date ? calendarDay(Number(date[1]), Number(date[2]), Number(date[3])) : null;
  if (!calendar || !clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an unreadable scan clock`);
  const hour = Number(clock[1]) % 12 + (clock[3]!.toUpperCase() === 'P' ? 12 : 0);
  return `${calendar}T${String(hour).padStart(2, '0')}:${clock[2]}:00`;
}

/** The reply for one waybill: its scans newest first, on Malaysia's clock. */
export function parseJtMy(html: string, number: string): CarrierResult {
  const $ = load(html);
  const cards = $('.accordion-item');
  if (!cards.length) {
    if (NOT_FOUND.test($('.alert').text())) throw new NotFoundError(PROVIDER);
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply without its waybill`);
  }
  // The page puts an invisible joiner after the waybill.
  const waybill = normalizeTrackingNumber(clean(cards.find('.accordion-header .fw-bold').first().text(), 80).replace(/\p{Cf}/gu, ''));
  if (cards.length !== 1 || waybill !== number) throw new SchemaError(PROVIDER, `${PROVIDER} answered for another waybill`);

  const events: CarrierEvent[] = [], couriers: (NamedCourier | null)[] = [], seen = new Set<string>();
  let day = '';
  for (const element of cards.find('.accordion-body .text-sm-end, .accordion-body .container > .row').toArray()) {
    const row = $(element);
    if (row.is('.text-sm-end')) { day = clean(row.text(), 40); continue; }
    const words = row.children('.col-7'), label = clean(words.find('span.fw-bold').first().text(), 120);
    const sentence = clean(words.children('div').eq(1).text(), 500);
    const local_time = wallClock(day, clean(row.find('.fw-b').first().text(), 20));
    if (!label && !sentence) throw new SchemaError(PROVIDER, `${PROVIDER} returned a scan without words`);
    const named = COURIER.exec(sentence);
    const description = (named ? sentence.replace(COURIER, '') : sentence).replace(/\s*【\s*([^【】]*?)\s*】/gu, ' $1').trim() || label;
    const location = clean(words.find('.text-muted').first().text(), 160).replace(/^\((.*)\)$/, '$1').trim();
    // Gateways write the same scan several times.
    const key = JSON.stringify([local_time, label, location, description]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (seen.size > MAX_SCANS) throw new SchemaError(PROVIDER, `${PROVIDER} returned an oversized history`);
    const staged = jtMyStage(label, sentence);
    // Dated here, not by its site's name: "PEN GATEWAY" is Penang's, and a town in India is called Pen.
    events.push({ time: `${local_time}${JT_MY_OFFSET}`, local_time, time_zone: JT_MY_ZONE, time_zone_basis: 'carrier', description, ...(location ? { location } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
    couriers.push(named ? { name: named[1]!, ...(PHONE.test(named[2] ?? '') ? { phone: named[2]! } : {}) } : null);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, `${PROVIDER} knows the waybill and has no scan yet`, { reason: 'listed' });
  const newest = events.find((event) => event.stage);
  return {
    status: newest ? languageStageStatus(newest.stage as Stage) : 'unknown',
    ...(newest ? { current_stage: newest.stage, current_stage_source: newest.stage_source } : {}),
    last_status_text: events[0]!.description!, last_update: events[0]!.time!, last_update_local: events[0]!.local_time!, expected_delivery: null,
    ...courierFields(couriers), timezone: JT_MY_ZONE, events,
  };
}
