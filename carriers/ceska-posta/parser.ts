import { isValidS10TrackingNumber, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectByDay, lastMovement } from '../../core/result/pickup.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import { calendarDay, countryCode, zonedTime } from '../../core/time/index.js';
import { clean, cleanScalar, textFromHtml } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { ceskaPostaStage, isCeskaPostaNotice, RETURN_STARTS } from './status.js';

export const PROVIDER = 'Česká pošta';
// A long history is a few kilobytes.
export const CESKA_POSTA_MAX_BYTES = 256_000;

const MAX_ROWS = 500;
const MAX_EVENTS = 100;
// A row's state code, kept as written: some, such as Hz, have a lower-case letter.
const CODE = /^-?[A-Za-z0-9]{1,4}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
// The day of the delivery is written the Czech way beside the rows' dates: "5.3.2026".
const CZECH_DAY = /^(\d{1,2})\. ?(\d{1,2})\. ?(\d{4})$/;
// Rows the service adds to every answer, which are not scans: a line pointing
// to the customer line, no record for the number, and a type it does not show.
const INFO = '-1';
const NO_RECORD = '-3';
const WITHHELD = '-4';
const ZONE = 'Europe/Prague';
// Whose telephone the answer gives: the courier's or the contracted courier's. The others are an office's.
const COURIER_CONTACTS = new Set(['1', '4']);
const PHONE = /^\+?\d[\d ]{7,18}$/;
// Before the item waits, arrives or goes back.
const ON_ITS_WAY = new Set<Stage>(['registered', 'accepted', 'in_transit', 'customs', 'out_for_delivery']);
// The postal union's name for China, which the service writes and `countryCode` does not read.
const CHINA = "China (People's Rep)";

/**
 * Česká pošta's domestic numbers are two letters, ten digits and a letter
 * (DR for Balíkovna and parcels, BA and others for registered items); it also
 * tracks S10 items, its own and those other posts send to the Czech Republic.
 */
export function normalizeCeskaPostaNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (/^[A-Z]{2}\d{10}[A-Z]$/.test(number) || isValidS10TrackingNumber(number)) return number;
  throw new InvalidInputError(PROVIDER, 'Česká pošta tracks its own item numbers and S10 item codes');
}

interface Row { readonly code: string; readonly day: string; readonly text: string; readonly note: string; readonly place: string; readonly index: number }

function rowOf(value: unknown, index: number): Row {
  if (!isRecord(value)) throw new SchemaError(PROVIDER, 'Česká pošta returned an invalid row');
  const code = clean(value.id, 8);
  const match = typeof value.date === 'string' ? DAY.exec(value.date.trim()) : null;
  const day = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  if (!CODE.test(code) || !day) throw new SchemaError(PROVIDER, 'Česká pošta returned a row without a code or date');
  // A delivery attempt's row gives its clock, kept after its words. Its
  // coordinates are not read: they place the recipient.
  const attempt = /^\d{4}-\d{2}-\d{2}[ T](\d{2}:\d{2})(?::\d{2})?/.exec(clean(value.timeDeliveryAttempt, 40))?.[1];
  const text = textFromHtml(value.text, 300);
  const office = textFromHtml(value.postoffice, 160);
  const postcode = cleanScalar(value.postcode, 10);
  const place = [office, /^\d{5}$/.test(postcode) ? postcode : ''].filter(Boolean).join(', ');
  return { code, day, text, note: attempt ?? '', place, index };
}

/** The day the service expects the delivery, with its hours when it gives both. */
function deliveryEstimate(attributes: Record<string, unknown>):
Pick<CarrierResult, 'expected_delivery' | 'expected_delivery_from' | 'unread_estimates' | 'unread_estimate_values'> {
  const { dorucovaniDate: date, dorucovaniOd: from, dorucovaniDo: to } = attributes;
  const match = DAY.exec(clean(date, 20).replace(CZECH_DAY, (_, d: string, month: string, year: string) => `${year}-${month.padStart(2, '0')}-${d.padStart(2, '0')}`));
  const day = match ? calendarDay(Number(match[1]), Number(match[2]), Number(match[3])) : null;
  const [start, end] = [from, to].map((hour) => (day ? zonedTime(`${day} ${clean(hour, 20)}`, 'yyyy-MM-dd HH:mm', ZONE) : null));
  if (start && end && start.timestamp < end.timestamp) return { expected_delivery: end.iso, expected_delivery_from: start.iso };
  return { expected_delivery: day,
    ...unreadEstimates({ 'attributes.dorucovaniDate': day ? null : date, 'attributes.dorucovaniOd': from, 'attributes.dorucovaniDo': to }) };
}

/**
 * The tracking service's answer for one number: its rows, each with a state
 * code, a calendar day and English wording, in no strict order. An unknown
 * number comes back with a single row saying there is no record.
 */
export function parseCeskaPosta(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizeCeskaPostaNumber(rawNumber);
  if (isRecord(payload) && 'ident' in payload) throw new IndeterminateError(PROVIDER, 'Česká pošta returned an error instead of the item');
  if (!Array.isArray(payload) || payload.length !== 1 || !isRecord(payload[0])) {
    throw new SchemaError(PROVIDER, 'Česká pošta did not return one item');
  }
  const item = payload[0];
  if (typeof item.id !== 'string' || item.id.trim().toUpperCase() !== number) {
    throw new SchemaError(PROVIDER, 'Česká pošta answered for a different item');
  }
  const states = isRecord(item.states) ? item.states.state : undefined;
  if (!Array.isArray(states) || states.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Česká pošta returned an invalid item history');
  const rows = states.map(rowOf).filter(row => row.code !== INFO);
  const notices = rows.filter(row => row.code === NO_RECORD || row.code === WITHHELD);
  if (notices.length) {
    // Only an answer made of the no-record notice alone is a missing item.
    if (notices.length === rows.length && notices.every(row => row.code === NO_RECORD)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, notices.some(row => row.code === WITHHELD)
      ? 'Česká pošta does not show this item type' : 'Česká pošta returned a notice next to the item history');
  }
  if (!rows.length) throw new IndeterminateError(PROVIDER, 'Česká pošta returned no rows');

  const scans: { event: CarrierEvent; row: Row }[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const event: CarrierEvent = { local_time: row.day,
      description: `${row.text || row.code}${row.note ? ` (${row.note})` : ''}`, provider_code: row.code,
      ...(row.place ? { location: row.place } : {}) };
    const identity = JSON.stringify(event);
    if (seen.has(identity)) continue;
    seen.add(identity);
    scans.push({ event, row });
  }
  // Newest day first. Rows of one day come oldest first, so their order is
  // reversed; the tracking page lists them the same way.
  scans.sort((left, right) => right.row.day.localeCompare(left.row.day) || right.row.index - left.row.index);

  // Oldest first: a notice keeps the stage of the row before it, and the rows
  // after the item was sent back are its way back, which ends with its sender.
  let returning = false;
  let previous: Stage | undefined;
  for (const { event, row } of [...scans].reverse()) {
    if (RETURN_STARTS.has(row.code)) returning = true;
    if (isCeskaPostaNotice(row.code)) {
      if (previous) Object.assign(event, { stage: previous, stage_source: 'none' });
      continue;
    }
    const classified = ceskaPostaStage(row.code, row.text);
    if (classified) Object.assign(event, returning ? onReturnLeg(classified.stage) : { stage: classified.stage }, { stage_source: classified.source });
    if (RETURN_STARTS.has(row.code)) event.return_state = 'under_way';
    previous = event.stage as Stage | undefined;
  }
  const events = scans.map(scan => scan.event);

  const decider = scans.find(scan => !isCeskaPostaNotice(scan.row.code)) ?? scans[0]!;
  const stage = decider.event.stage as Stage | undefined;
  // The office or box an item waits at is its pickup point; a delivered item
  // was collected there when it waited there last. A return's is the sender's.
  let point = '';
  if (!returning) {
    if (stage === 'ready_for_pickup') point = decider.row.place;
    else if (stage === 'delivered') {
      const earlier = scans.slice(scans.indexOf(decider) + 1);
      if (lastMovement(earlier.map(scan => scan.event)) === 'ready_for_pickup') {
        point = earlier.find(scan => scan.event.stage === 'ready_for_pickup' && !isCeskaPostaNotice(scan.row.code))?.row.place ?? '';
      }
    }
  }
  const attributes = isRecord(item.attributes) ? item.attributes : {};
  const weight = typeof attributes.weight === 'number' && Number.isFinite(attributes.weight) && attributes.weight > 0 && attributes.weight < 10_000
    ? attributes.weight : null;
  // The country an item goes to, by its English name.
  const country = clean(attributes.zemeUrceni, 80);
  const destination = country === CHINA ? 'CN' : countryCode(country);
  const phone = COURIER_CONTACTS.has(cleanScalar(attributes.telefonTyp, 4)) ? cleanScalar(attributes.telefonCislo, 24) : '';

  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: decider.event.stage_source } : {}),
    last_status_text: decider.event.description!,
    last_update: null,
    last_update_local: events[0]!.local_time!,
    ...(stage && ON_ITS_WAY.has(stage) && !returning ? deliveryEstimate(attributes) : { expected_delivery: null }),
    ...(PHONE.test(phone) ? { courier_phone: phone } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...collectByDay(returning ? undefined : stage, attributes.ulozeniDo),
    ...(weight ? { weight_kg: weight } : {}),
    ...(destination ? { destination_country: destination } : country ? { destination_country_name: country } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}
