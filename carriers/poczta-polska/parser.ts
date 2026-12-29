import { DateTime } from 'luxon';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { eventPoint, type CarrierEvent, type CarrierResult, type EventPoint } from '../../core/result/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { explicitOffsetTime, firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { hasSeveralClocks, mainZone } from '../../places/zones.js';
import { pocztaPolskaPartnerClock, type PocztaPolskaPartnerClock } from './clock.js';
import { isPocztaPolskaSystemOffice } from './identity.js';
import { classifyPocztaPolskaStatus, entersPoland, isPocztaPolskaRound, leavesPoland, movesNothing, startsPocztaPolskaReturn } from './status.js';

export function normalizePocztaPolskaNumber(raw: string): string {
  const number = raw.toUpperCase().replace(/\s/g, '');
  if (!/^(?:\d{18,20}|PX\d{10}|PUH\d{13})$/.test(number) && !isValidS10TrackingNumber(number)) {
    throw new InvalidInputError('poczta-polska', 'Poczta Polska requires a parcel barcode or valid postal tracking number');
  }
  // Eighteen digits are the barcode's SSCC without its GS1 application identifier 00, which the
  // label prints apart. The service knows the parcel only under the whole barcode.
  if (number.length === 18) return `00${number}`;
  if (number.length !== 19) return number;
  // The official widget appends the GS1 check digit to a 19-digit reference
  // before submitting it. The JSON service itself does not resolve that alias.
  const sum = [...number].reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 1 : 3), 0);
  return `${number}${(10 - sum % 10) % 10}`;
}

// Poczta Polska's own offices carry an office type. Its platform for senders'
// item data, "Elektroniczny Nadawca", carries none but is Poczta Polska's own
// system in Poland. Scans relayed from partners abroad carry none and keep the
// sending country's wall clock; an office code alone could be a foreign postcode.
function polishOffice(office: unknown): boolean {
  return isRecord(office) && (clean(office.officeType, 40) !== ''
    || clean(office.name, 160).toLowerCase() === 'elektroniczny nadawca');
}

// A Polish office dates its scans on Polish time. A wall clock the zone skips
// or repeats stays local.
function zoneTime(local: string, zone: string): string | null {
  const parsed = firstOccurrence(DateTime.fromISO(local, { zone }));
  if (!parsed.isValid || parsed.toISO({ includeOffset: false, suppressMilliseconds: true }) !== local
    || parsed.getPossibleOffsets().length !== 1) return null;
  return parsed.toISO({ suppressMilliseconds: true });
}

function eventClock(value: unknown, polish: boolean, partner: PocztaPolskaPartnerClock | null): Record<string, string> {
  if (value != null && typeof value !== 'string') throw new SchemaError('poczta-polska', 'Poczta Polska returned an invalid clock field');
  const raw = clean(value, 64);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/i.test(raw)) {
    const parsed = explicitOffsetTime(raw);
    if (parsed) return { time: parsed.iso };
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/.test(raw)) {
    // UTC validates the calendar only. It is never attached to local digits.
    const parsed = DateTime.fromISO(raw, { zone: 'UTC' });
    const local = parsed.isValid ? parsed.toISO({ includeOffset: false, suppressMilliseconds: true }) : null;
    const time = local && polish ? zoneTime(local, 'Europe/Warsaw') : null;
    if (time) return { time };
    const relayed = local && !polish && partner ? zoneTime(local, partner.zone) : null;
    if (local && relayed) return { local_time: local, time: relayed, time_zone: partner!.zone, time_zone_basis: partner!.basis };
    if (local) return { local_time: local };
  }
  return raw ? { provider_time_text: raw } : {};
}

function officeAddress(office: unknown): Record<string, unknown> {
  return isRecord(office) && isRecord(office.description) ? office.description : {};
}

/** Where Poczta Polska puts the office on its map. */
function officePoint(office: unknown): EventPoint | null {
  const { latitude, longitude } = officeAddress(office);
  return eventPoint(latitude, longitude);
}

/** The office that holds an item, by its name, then its address as the page prints it. */
function pickupOffice(name: string, office: unknown): string {
  const address = officeAddress(office);
  const line = (...parts: [unknown, number][]) => parts.map(([value, max]) => clean(value, max)).filter(Boolean).join(' ');
  return [name, [clean(address.street, 160) && line([address.street, 160], [address.houseNumber, 20]), line([address.zipCode, 16], [address.city, 80])]
    .filter(Boolean).join(', ')].filter(Boolean).join('\n');
}

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

/**
 * When the Polish office that holds an item is open, as the page prints it beside the office: a day by its name or
 * Monday to Friday together, the second half of a day in fields of its own, and a Saturday or Sunday that isn't told
 * is closed. A sorting centre's round-the-clock hours are no counter's.
 */
function officeHours(office: unknown): PickupHours | null {
  const { openingHours } = officeAddress(office);
  const type = isRecord(office) ? clean(office.officeType, 40) : '';
  if (!type || type.startsWith('CP') || !isRecord(openingHours)) return null;
  const told = (day: string): DayHours | null | undefined => {
    const spans = openingHours[day];
    if (!Array.isArray(spans) || !spans.length) return undefined;
    if (!spans.every(isRecord)) return null;
    return dayHours(spans.flatMap((span): [unknown, unknown][] => [[span.from, span.to], ...(span.from2 || span.to2 ? [[span.from2, span.to2] as [unknown, unknown]] : [])]));
  };
  if (!['businessDays', ...WEEKDAYS].some(told)) return null;
  // A Sunday on which shops may trade has hours of its own, and nothing says which Sunday is one.
  const trading = told('sundayTrade') !== undefined;
  const week = WEEKDAYS.map((day, index) => {
    if (day === 'sunday' && trading) return null;
    const own = told(day);
    if (index < 5) return (own === undefined ? told('businessDays') : own) ?? null;
    return own === undefined ? [] : own;
  });
  return pickupHours({ time_zone: 'Europe/Warsaw', read_at: new Date().toISOString(), week });
}

export function parsePocztaPolska(payload: unknown, number: string): CarrierResult {
  const requested = normalizePocztaPolskaNumber(number);
  if (!isRecord(payload) || !Number.isInteger(payload.mailStatus) || typeof payload.number !== 'string'
    || payload.number.trim().toUpperCase() !== requested) throw new SchemaError('poczta-polska', 'Poczta Polska returned an invalid parcel envelope');
  if (payload.mailStatus === -1 && !Object.hasOwn(payload, 'mailInfo')) throw new NotFoundError('poczta-polska');
  // Status 1 is an item under a number that has been used more than once. The page shows its history like any other.
  if (payload.mailStatus !== 0 && !(payload.mailStatus === 1 && Object.hasOwn(payload, 'mailInfo'))) throw new IndeterminateError('poczta-polska', 'Poczta Polska returned an ambiguous or incomplete parcel result');
  const item = payload.mailInfo;
  // Unregistered letter post is answered with its mail type alone: there is no history to read.
  if (isRecord(item) && item.typeOfMailCode === 'UNREGISTERED_MAIL_TYPE' && !Object.hasOwn(item, 'events')) {
    throw new IndeterminateError('poczta-polska', 'Poczta Polska keeps no history for unregistered mail');
  }
  if (!isRecord(item) || typeof item.number !== 'string' || item.number.trim().toUpperCase() !== requested
    || !Array.isArray(item.events) || item.events.length > 500) throw new SchemaError('poczta-polska');
  if (item.components != null && (!Array.isArray(item.components) || item.components.length > 100
    || !item.components.every(component => typeof component === 'string' && component.trim().length > 0 && component.length <= 80))) {
    throw new SchemaError('poczta-polska', 'Poczta Polska returned an invalid component list');
  }
  if (item.typeOfMailCode === 'PPL' || (Array.isArray(item.components) && item.components.length > 0)) {
    throw new IndeterminateError('poczta-polska', 'Poczta Polska grouped consignments require parcel-level history');
  }
  // Source rows run oldest first. A return scan turns the rest of the trip
  // around: its scans are the return under way, and a final delivery is the
  // sender's. An item sent abroad that enters Poland again after it left is on
  // its way back too, also when no scan says so.
  let returning = false;
  const sentAbroad = item.dispatchCountryCode === 'PL' && typeof item.recipientCountryCode === 'string'
    && /^(?!PL$)[A-Z]{2}$/.test(item.recipientCountryCode);
  let left = false;
  // Missent, it can come back on its way out: only what follows its last departure is the way back.
  const departure = item.events.reduce((last: number, raw, index) => (isRecord(raw) && leavesPoland(clean(raw.code, 40)) ? index : last), -1);
  const partner = pocztaPolskaPartnerClock(requested, item.recipientCountryCode);
  // Past its departure, a scan that names no place in a country of several clocks is on the one most of its people live
  // on, not on Poland's, which the scans before it would lend.
  const farZone = sentAbroad && hasSeveralClocks(item.recipientCountryCode as string) ? mainZone(item.recipientCountryCode as string) : null;
  const abroad: PocztaPolskaPartnerClock | null = partner ?? (farZone ? { zone: farZone, basis: 'destination' } : null);
  const offices = new Map<CarrierEvent, unknown>();
  const projected = item.events.map((raw, index): CarrierEvent => {
    if (!isRecord(raw)) throw new SchemaError('poczta-polska');
    if (raw.canceled === true) throw new IndeterminateError('poczta-polska', 'Poczta Polska returned an invalidated scan');
    const description = clean(raw.name, 500);
    const code = clean(raw.code, 40);
    if (!description || !code) throw new SchemaError('poczta-polska', 'Poczta Polska returned an incomplete scan');
    const office = isRecord(raw.postOffice) ? clean(raw.postOffice.name, 160) : '';
    const location = isPocztaPolskaSystemOffice(office) ? '' : office;
    const mapped = classifyPocztaPolskaStatus(code);
    if (startsPocztaPolskaReturn(code, isRecord(raw.state) ? clean(raw.state.code, 16) : '')
      || (sentAbroad && left && index > departure && entersPoland(code))) returning = true;
    left ||= leavesPoland(code);
    const stage = returning && mapped ? returnLegStage(mapped.stage) : mapped?.stage;
    const point = location ? officePoint(raw.postOffice) : null;
    const event: CarrierEvent = { ...eventClock(raw.time, polishOffice(raw.postOffice), left && !returning && !location ? abroad : partner), description, provider_code: code,
      ...(location ? { location } : {}), ...(point ? { point } : {}), ...(stage ? { stage } : {}), ...(returning ? { provider_leg: 'return' } : {}) };
    offices.set(event, raw.postOffice);
    return event;
  });
  if (!projected.length) throw new IndeterminateError('poczta-polska', 'Poczta Polska returned no parcel history');
  // The post can write the round down hours after the delivery it led to. The item's own flag tells that round from a new
  // one: while the item is finished, a round listed after the scan that finished it keeps that scan's stage and moves nothing.
  // One dated before that scan is the round that led to it: it moves nothing either, and stays the round.
  const finish = item.finished === true
    ? item.events.reduce((last: number, raw, index) => (isRecord(raw) && raw.finished === true ? index : last), -1) : -1;
  const ended = projected[finish]?.stage;
  const writtenLate = new Set(ended === 'delivered' || ended === 'returned'
    ? projected.slice(finish + 1).filter(event => isPocztaPolskaRound(event.provider_code!)) : []);
  const endedAt = Date.parse(projected[finish]?.time ?? '');
  for (const event of writtenLate) if (!(Date.parse(event.time ?? '') < endedAt)) Object.assign(event, { stage: ended, stage_source: 'none' });
  // The widget's last source row is current, so the provider's order stands even
  // when every scan is dated: the clocks never reorder it.
  projected.reverse();
  const seen = new Set<string>();
  const events = projected.filter(event => {
    const key = JSON.stringify(event);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  const latest = events.find(event => !movesNothing(event.provider_code!) && !writtenLate.has(event)) ?? events[0]!;
  const mapped = classifyPocztaPolskaStatus(latest.provider_code!);
  const current = mapped && latest.stage && latest.stage !== mapped.stage ? { status: 'exception' as const, stage: latest.stage } : mapped;
  const hours = current?.stage === 'ready_for_pickup' && latest.location ? officeHours(offices.get(latest)) : null;
  const weight = item.weight;
  const country = item.recipientCountryCode;
  const service = clean(item.typeOfMailName, 80);
  return { status: current?.status ?? 'unknown', ...(current ? { current_stage: current.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}), expected_delivery: null,
    // The office holding the item is where it waits.
    ...(current?.stage === 'ready_for_pickup' && latest.location ? { pickup_point: pickupOffice(latest.location, offices.get(latest)) } : {}),
    ...(hours ? { pickup_hours: hours } : {}),
    // Only a scan at a Polish office has an instant to date the delivery.
    ...(current?.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    ...(service ? { service_name: service } : {}),
    ...(typeof weight === 'number' && Number.isFinite(weight) && weight > 0 ? { weight_kg: weight } : {}),
    ...(typeof country === 'string' && /^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...(number.toUpperCase().replace(/\s/g, '') !== requested ? { canonical_tracking_number: requested } : {}),
    events: events.slice(0, 100) };
}
