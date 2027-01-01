import { DateTime } from 'luxon';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult, ImportCharges } from '../../core/result/index.js';
import { collectByDay } from '../../core/result/pickup.js';
import { dayHours, pickupHours, pointTimeZone, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { countryCode as countryOfName, firstOccurrence, zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { classifyBpostStatus, isReturnedToLandmark, isUncollected, NOT_COLLECTED, PAYMENT_REQUIRED } from './status.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import type { Stage } from '../../core/status/index.js';

/** Barcodes, postal S10 numbers, and bpost's `JJBE` licence plate, as on a registered letter or a parcel. */
export function normalizeBpostNumber(raw: string): string {
  const number = raw.toUpperCase().replace(/[\s.-]/g, '');
  if (!/^(?:\d{18}|\d{24}|\d{30}|JJBE[A-Z]\d{18}(?:\d{4})?)$/.test(number) && !isValidS10TrackingNumber(number)) {
    throw new InvalidInputError('bpost', 'bpost requires a parcel barcode or postal tracking number');
  }
  return number;
}

/** A two-letter country code, or '' for anything else. */
function countryCode(value: unknown): string {
  const code = clean(value, 8).toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : '';
}

const LANGUAGES = ['en', 'fr', 'nl', 'de'];

/** A field bpost gives per language, in the first of these languages it provides. */
function localized(field: unknown, maxLength: number, languages: readonly string[] = LANGUAGES): string {
  return isRecord(field) ? languages.map((language) => clean(field[language], maxLength)).find(Boolean) ?? '' : '';
}

// The steps for which bpost's tracker shows "Collected" at the delivery point
// instead of "Delivered to" the recipient's address.
const COLLECTED_STEPS = new Set(['PICKED_UP_IN_POST_OFFICE', 'PICKED_UP_IN_POST_POINT', 'PICKED_UP_IN_KARIBOO_POINT',
  'PICKED_UP_IN_PARCEL_LOCKER', 'PICKED_UP_IN_SHOP', 'PICKED_UP_IN_PICKUP_POINT_INTERNATIONAL']);

/**
 * The pickup point's name, then its street and number, then "postcode town",
 * in one language. The name alone when the street or town is missing. Its code
 * is not read.
 */
function pickupPoint(point: unknown): string {
  if (!isRecord(point)) return '';
  const name = localized(point.name, 160);
  const language = LANGUAGES.find((code) => localized(point.street, 120, [code]) && localized(point.municipality, 80, [code]));
  if (!name || !language) return name;
  // A number or postcode reads the same in every language.
  const any = [language, ...LANGUAGES];
  const street = [localized(point.street, 120, [language]), localized(point.streetNumber, 16, any)].filter(Boolean).join(' ');
  const town = [localized(point.postcode, 16, any), localized(point.municipality, 80, [language])].filter(Boolean).join(' ');
  return [name, street, town].join('\n');
}

const WEEKDAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

/** The week bpost's tracker lists under the point, where a day without openings counts as closed beside open ones. */
function pointHours(point: unknown, readAt: Date): PickupHours | null {
  if (!isRecord(point) || !Array.isArray(point.openingSchedules)) return null;
  const listed = point.openingSchedules.filter(isRecord);
  const week = WEEKDAYS.map((weekday): DayHours | null => {
    const entries = listed.filter(({ dayOfTheWeek }) => clean(dayOfTheWeek, 16).toUpperCase() === weekday);
    const openings = entries.length === 1 ? entries[0]!.openingHours : null;
    // The tracker prints "" as a closed Sunday.
    if (openings === '') return [];
    return Array.isArray(openings) ? dayHours(openings.map((opening) => isRecord(opening) ? [opening.open, opening.close] : [null, null])) : null;
  });
  if (!week.some((day) => day?.length)) return null;
  return pickupHours({ time_zone: pointTimeZone('BE', localized(point.postcode, 16)), read_at: readAt.toISOString(), week });
}

/** The recipient's name and address, when the reply gives them as text. */
function receiverOf(receiver: unknown): Pick<CarrierResult, 'receiver_name' | 'receiver_address'> {
  if (!isRecord(receiver)) return {};
  const name = clean(receiver.name, 160);
  const address = clean(receiver.address, 300);
  return { ...(name ? { receiver_name: name } : {}), ...(address ? { receiver_address: address } : {}) };
}

/**
 * The delivery time, on Brussels time. bpost gives it without an offset and its
 * own page prints it as it comes, so it is read only for a receiver in Belgium.
 */
function deliveredInBelgium(value: unknown): string {
  if (!isRecord(value)) return '';
  const day = clean(value.day, 16);
  const clock = clean(value.time, 16);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}(?::\d{2})?$/.test(clock)) return '';
  return zonedTime(`${day} ${clock}`, clock.length === 5 ? 'yyyy-MM-dd HH:mm' : 'yyyy-MM-dd HH:mm:ss', 'Europe/Brussels')?.iso ?? '';
}

// The steps on the way to a pick-up point or locker.
const TO_POINT = /^(?:ON_THE_WAY_TO|PROCESSING)_(?:POST_OFFICE|POST_POINT|POSTAL_OFFICE|KARIBOO_POINT|PARCEL_LOCKER)(?:_AVISE)?$/;

/** A day bpost gives ("2026-01-05") with a clock of it, "HH:mm", when it gives one. */
const dayAt = (day: unknown, time: unknown): string => [clean(day, 16), clean(time, 16)].filter(Boolean).join(' ');

/**
 * When bpost's tracker expects the delivery: its "Scheduled delivery" on the way to a pick-up point, else its
 * "Estimated delivery date" with the slot of that day, or its two days while the parcel is being prepared.
 */
function estimateOf(item: Record<string, unknown>): WindowEstimate {
  const step = isRecord(item.activeStep) ? item.activeStep.knownProcessStep : undefined;
  const text = isRecord(item.processOverview) ? item.processOverview.activeStepTextKey : undefined;
  if ([step, text].some((key) => typeof key === 'string' && TO_POINT.test(key))) {
    const from = isRecord(item.earliestAvailableTime) ? item.earliestAvailableTime : {};
    return windowEstimate(dayAt(from.day, from.time), dayAt(from.day, from.time));
  }
  const range = isRecord(item.expectedDeliveryTimeRange) ? item.expectedDeliveryTimeRange : {};
  if (step === 'IN_PREPARATION' && range.day2) return windowEstimate(range.day, range.day2);
  return range.time1 && range.time2 ? windowEstimate(dayAt(range.day, range.time1), dayAt(range.day, range.time2)) : windowEstimate(range.day, range.day);
}

/** The partner whose tracking page bpost links for the delivery, under bpost's own barcode. */
function partnerOf(item: Record<string, unknown>, canonical: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const page = clean(item.partnerDeliveryTrackingUrl, 500);
  const partner = page ? carrierIdFromPartner(clean(item.partnerName, 100), page) : undefined;
  return partner && partner !== 'bpost' ? { delivery_carrier: partner, ...(canonical ? { delivery_tracking_number: canonical } : {}) } : {};
}

/** Where a delivery's words say the parcel was left: "Item delivered in mailbox", "… at a safe place", "… at one of your neighbours". */
const LEFT = /^(?:Item|Your parcel was) delivered (?:in|at)(?: a)? (mailbox|safe ?place|one of your neighbours)\b/iu;

/** bpost's own fee among the import charges, "CUSTOMS FORMALITIES BPOST": the others are the customs authority's. */
const BPOST_FEE = '125';

/**
 * The import charges bpost lists for an item from outside the EU, and whether they are paid: its tracker shows them as
 * due while `showPaymentRequired` is set, and as paid by `customsPaymentStatus`. Nothing owed says nothing.
 */
function importCharges(item: Record<string, unknown>): { import_charges?: ImportCharges } {
  const customs = isRecord(item.customs) ? item.customs : {};
  const total = customs.Amount;
  const currency = clean(customs.Currency, 3);
  if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0 || !/^[A-Z]{3}$/.test(currency)) return {};
  const listed = isRecord(customs.AdditionalDetails) ? customs.AdditionalDetails.Codes : null;
  const charge = Array.isArray(listed) ? listed.filter(isRecord).find((entry) => entry.Code === BPOST_FEE) : undefined;
  const value = clean(charge?.Value, 12);
  const fee = /^\d{1,6}(?:\.\d{1,2})?$/.test(value) && Number(value) <= total ? Number(value) : 0;
  const paid = item.customsPaymentStatus === 'PAID' ? true : item.showPaymentRequired === true ? false : undefined;
  return { import_charges: { currency, customs: Math.round((total - fee) * 100) / 100, ...(fee ? { carrier_fee: fee } : {}),
    ...(paid === undefined ? {} : { paid }) } };
}

/**
 * The locker brands bpost's tracker puts in place of a scan's `{{bboxRebrand}}`, by the item's
 * `bboxRebrandCategory`, in its English translations. An unknown brand reads as a parcel locker.
 */
const LOCKER_BRANDS: Readonly<Record<string, string>> = { parcelLocker: 'Parcel Locker', bbox: 'bbox locker' };

function lockerBrand(category: unknown): string {
  return typeof category === 'string' && Object.hasOwn(LOCKER_BRANDS, category) ? LOCKER_BRANDS[category]! : 'parcel locker';
}

/**
 * A scan's wall clock on Brussels time, or '' for one the change to summer time skips. bpost
 * dates its scans in Belgium on Belgian time: its reply also carries the item's creation as an
 * instant, and that is the pre-advice scan's clock read on Brussels time.
 */
function brusselsTime(local: string): string {
  const zoned = firstOccurrence(DateTime.fromISO(local, { zone: 'Europe/Brussels' }));
  return zoned.isValid && zoned.toISO({ includeOffset: false, suppressMilliseconds: true }) === local
    ? zoned.toISO({ suppressMilliseconds: true }) ?? '' : '';
}

/**
 * Names bpost's feed gives as a scan's location that are no place: "LCI" on its receipt of the shipper's
 * data, and the sorting lines "PSM IN PARCELS", "PSM AX BEUMER" and "TRI ISC NBX". bpost's own tracker shows no
 * place for any scan.
 */
const NOT_PLACES: ReadonlySet<string> = new Set(['LCI', 'PSM IN PARCELS', 'PSM AX BEUMER', 'TRI ISC NBX']);
/** A sorting centre's machine after its town: "Example Town X Parcel Sorter", "EXAMPLE TOWN X Sector sorting". */
const SORTER = / X (?:(?:Parcel|MANU) Sorter|Sector sorting)$/i;
/** The announcement of a parcel, Landmark Global's among them. */
const ANNOUNCEMENT = /^item is announced\b/i;
/** bpost's line for a return label's parcel, sorted on its way to the shop. */
const RETURN_SORTED = 'The return item has been sorted and will be made available for the sender';

/** A location name bpost's feed gives, a sorting machine's as its town, or nothing when it is no place. */
export const bpostPlaceName = (name: string): string => (NOT_PLACES.has(name.replace(/\s+/g, ' ').trim().toUpperCase()) ? '' : name.trim().replace(SORTER, ''));

// A postal partner's scan that bpost relays names the partner's office: its code, then its country's name and
// code, in fixed-width columns ("PTLISL  Portugal  PT").
const RELAYED_OFFICE = /^(\S+) (\S.*) ([A-Z]{2})$/;
// A UPU office of exchange's code: its country's, three letters for the airport or place, and one more.
const EXCHANGE_OFFICE = /^[A-Z]{5}[A-Z0-9]$/;

/**
 * A scan's place from the location name and country code bpost gives: the name with the code, or, for a
 * partner's office, whose name already gives its country twice, the country's name once. An office of
 * exchange keeps its code before it ("PTLISL, Portugal"), which places the office in its airport's town;
 * another code names nothing a reader can use.
 */
export function bpostPlace(name: string, country: string): string {
  const [, code, countryName, named] = RELAYED_OFFICE.exec(name.replace(/\s+/g, ' ').trim()) ?? [];
  if (!code || !countryName || named !== country || countryOfName(countryName) !== country) {
    return [name, country].filter(Boolean).join(', ');
  }
  return EXCHANGE_OFFICE.test(code) && code.startsWith(country) ? `${code}, ${countryName}` : countryName;
}

/** A place an earlier release stored with a partner's office and its code ("PTLISL Portugal PT, PT") or with a sorting machine, as written now. */
export function bpostStoredPlace(location: string): string {
  const stored = /^(\S.*), ([A-Z]{2})$/.exec(location.trim());
  return stored ? bpostPlace(bpostPlaceName(stored[1]!), stored[2]!) : bpostPlaceName(location);
}

export function parseBpost(payload: unknown, number: string, readAt = new Date()): CarrierResult {
  const requested = normalizeBpostNumber(number);
  if (!isRecord(payload)) throw new SchemaError('bpost');
  // This is the explicit negative from the same anonymous batch request that
  // returns positive histories. The postcode-gated GET has different behavior.
  if (payload.error === 'NO_DATA_FOUND' && !Object.hasOwn(payload, 'items')) throw new NotFoundError('bpost');
  if (payload.error) throw new IndeterminateError('bpost', 'bpost returned an unrecognized lookup error');
  if (!Array.isArray(payload.items) || payload.items.length > 100 || !payload.items.every(isRecord)) throw new SchemaError('bpost');
  // A parcel from abroad is also found by its sender's barcode, which its item then names beside bpost's own.
  const matches = payload.items.filter((item) => item.searchCode === requested
    && (item.itemCode === requested || item.senderBarcode === requested));
  if (matches.length !== 1) throw new SchemaError('bpost', 'bpost did not return one matching parcel barcode');
  const item = matches[0]!;
  if (!Array.isArray(item.events) || item.events.length > 500) throw new SchemaError('bpost');
  const returnDelivery = item.retourOrBackToSender === true && isRecord(item.activeStep)
    && item.activeStep.knownProcessStep === 'DELIVERED_TO_SENDER';
  const destination = isRecord(item.receiver) ? countryCode(item.receiver.countryCode) : '';
  // A national parcel, sent from Belgium to Belgium, is scanned in Belgium even where a scan
  // names no country. An international one can be scanned abroad, on another clock.
  const origin = countryCode(item.countryOfDepurture) || (isRecord(item.sender) ? countryCode(item.sender.countryCode) : '');
  const national = origin === 'BE' && destination === 'BE';
  const events: CarrierEvent[] = [];
  const seen = new Set<string>();
  for (const raw of item.events) {
    if (!isRecord(raw)) throw new SchemaError('bpost', 'bpost returned an incomplete scan');
    // A scan without words in any language, where bpost's tracker prints "No description available", tells nothing.
    if (raw.key && typeof raw.key === 'object' && !Object.keys(raw.key).length) continue;
    const key = isRecord(raw.key) && isRecord(raw.key.EN) ? raw.key.EN : null;
    const description = clean(key?.description, 500).replaceAll('{{bboxRebrand}}', lockerBrand(item.bboxRebrandCategory));
    const date = clean(raw.date, 32);
    const clock = clean(raw.time, 16);
    const text = [date, clock].filter(Boolean).join(' ');
    if (!description || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}(?::\d{2})?$/.test(clock)) {
      throw new SchemaError('bpost', 'bpost returned a scan without valid wording or clock');
    }
    // UTC validates calendar digits only; the public feed supplies no offset.
    // Preserve provider order across locations instead of comparing wall clocks.
    const parsed = DateTime.fromFormat(text, clock.length === 5 ? 'yyyy-MM-dd HH:mm' : 'yyyy-MM-dd HH:mm:ss', { zone: 'UTC' });
    const local = parsed.isValid ? parsed.toISO({ includeOffset: false, suppressMilliseconds: true }) : null;
    if (!local) throw new SchemaError('bpost', 'bpost returned an invalid scan date');
    const country = isRecord(raw.location) ? countryCode(raw.location.countryCode) : '';
    const name = isRecord(raw.location) ? bpostPlaceName(clean(raw.location.locationName, 160)) : '';
    const location = isRecord(raw.location) ? bpostPlace(name, clean(raw.location.countryCode, 2)) : '';
    // A scan that names no place at all, or a country alone, is bpost's own record, on Brussels time
    // wherever the parcel is. So is one of a parcel sent abroad in the destination country, unless
    // it is the partner's scan relayed under its office ("PTLISL Portugal PT") or under its office
    // of exchange's code alone ("HKHKGA"), on the partner's clock.
    const office = name.endsWith(` ${country}`) || (EXCHANGE_OFFICE.test(name) && name.startsWith(country));
    const partner = destination !== 'BE' && country === destination && !office;
    const time = country === 'BE' || !location || !name || (national && !country) || partner ? brusselsTime(local) : '';
    const dedup = `${local}\u0000${description}\u0000${location}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    const mapped = classifyBpostStatus(description);
    // The official widget distinguishes delivery to the sender from recipient
    // delivery. Do not let the host's wording fallback reinterpret a return.
    // A delivery older than the end of an uncollected wait was the post abroad's, to the pick-up point.
    const atPoint = mapped?.stage === 'delivered' && events.some((event) => isUncollected(event.description!));
    if (item.retourOrBackToSender === true && mapped?.stage === 'delivered' && !returnDelivery && !atPoint) {
      throw new IndeterminateError('bpost', 'bpost returned an ambiguous return-delivery milestone');
    }
    const stage = atPoint ? 'ready_for_pickup' : returnDelivery && mapped?.stage === 'delivered' ? 'returned' : mapped?.stage;
    events.push({ ...(time ? { time } : { local_time: local }), description, ...(location ? { location } : {}),
      ...(stage ? { stage } : {}), ...(description === PAYMENT_REQUIRED && item.customsPaymentStatus !== 'PAID' ? { recipient_action: 'duties' } : {}),
      ...(isReturnedToLandmark(description) ? { return_state: 'under_way' } : {}),
      ...(item.retourOrBackToSender === true ? { provider_leg: 'return' } : {}) });
  }
  // One scan without words is a parcel bpost lists and says nothing of; several, and none with words, a changed answer.
  if (!events.length && item.events.length > 1) throw new SchemaError('bpost', 'bpost returned scans without wording');
  // bpost lists the parcel, as it does once the shipper's data arrives, without a scan yet.
  if (!events.length) throw new NoHistoryError('bpost', 'bpost lists the parcel without a scan yet', { reason: 'listed' });
  // Landmark Global's announcement of a parcel from abroad can come with arrivals at the same minute, written with its
  // data while the parcel is still at the sender's end: they move nothing and name no place the parcel has been. The
  // minute is the feed's wall clock, which an arrival at a facility abroad keeps while the announcement reads it on
  // Brussels time.
  const minute = (event: CarrierEvent) => (event.time ?? event.local_time ?? '').slice(0, 19);
  const announced = new Set(events.filter((event) => ANNOUNCEMENT.test(event.description!)).map(minute));
  for (const event of events) {
    if (event.stage !== 'in_transit' || !announced.has(minute(event))) continue;
    delete event.location;
    Object.assign(event, { stage: 'registered', stage_source: 'none' });
  }
  // bpost records the shipper's data again minutes after it asks for the import charges: the item still waits for the
  // payment, so that record is a notice under the request.
  for (let index = events.findIndex(({ description }) => description === PAYMENT_REQUIRED) - 1; events[index]?.stage === 'registered'; index -= 1) {
    Object.assign(events[index]!, { stage: 'customs', stage_source: 'none' });
  }
  // The post abroad's own sorting comes under bpost's line for a return label's parcel, also on a parcel bpost does not
  // call a return, and up to weeks after its delivery: that parcel stays delivered.
  const abroad = item.retourOrBackToSender !== true && destination !== 'BE';
  for (const event of events.slice(0, abroad ? Math.max(events.findIndex(({ stage }) => stage === 'delivered'), 0) : 0)) {
    if (event.description === RETURN_SORTED) Object.assign(event, { stage: 'delivered', stage_source: 'none' });
  }
  // Once its wait at the point is over, an item bpost calls a return is on its way to the sender. So is one the post
  // abroad returned to Landmark Global, whatever bpost calls it.
  const uncollected = item.retourOrBackToSender === true ? events.findIndex((event) => event.description === NOT_COLLECTED) : -1;
  const back = Math.max(uncollected, events.map((event) => isReturnedToLandmark(event.description!)).lastIndexOf(true));
  for (const event of events.slice(0, Math.max(back, 0))) if (event.stage) Object.assign(event, onReturnLeg(event.stage as Stage));
  const latest = events.find((event) => event.stage === 'registered' || event.stage_source !== 'none')!;
  const notice = latest.stage_source === 'none';
  const mapped = notice ? { status: 'pending' as const, stage: 'registered' as const } : classifyBpostStatus(latest.description!);
  const current = returnDelivery && mapped?.stage === 'delivered' ? { status: 'exception' as const, stage: 'returned' as const }
    : back > 0 && mapped && latest.stage !== mapped.stage ? { status: 'exception' as const, stage: latest.stage as Stage } : mapped;
  // The delivery point is the pickup point itself, apart from the receiver: bpost's
  // tracker shows it with opening hours and directions from its own coordinates.
  // It stays once the parcel is collected there, never after a door delivery.
  const collected = current?.stage === 'delivered' && isRecord(item.activeStep)
    && typeof item.activeStep.knownProcessStep === 'string' && COLLECTED_STEPS.has(item.activeStep.knownProcessStep);
  const point = current?.stage === 'ready_for_pickup' || collected ? pickupPoint(item.deliveryPoint) : '';
  const hours = point && current?.stage === 'ready_for_pickup' ? pointHours(item.deliveryPoint, readAt) : null;
  const left = current?.stage === 'delivered' ? LEFT.exec(latest.description!)?.[1] : undefined;
  const deliveredAt = current?.status === 'delivered' && destination === 'BE' ? deliveredInBelgium(item.actualDeliveryTime) : '';
  // The sender's barcode is kept only when it is an S10 number other than the one searched.
  const senderBarcode = clean(item.senderBarcode, 32).toUpperCase();
  const international = senderBarcode !== requested && isValidS10TrackingNumber(senderBarcode) ? senderBarcode : '';
  // On its way back bpost names the sender as the receiver and the recipient as the sender.
  const recipient = item.retourOrBackToSender === true ? item.sender : item.receiver;
  const recipientCountry = isRecord(recipient) ? countryCode(recipient.countryCode) : '';
  // Asked by the sender's barcode, the item gives bpost's own.
  const canonical = item.itemCode !== requested ? clean(item.itemCode, 40) : '';
  const service = clean(item.productName, 80).replaceAll('{{bboxRebrand}}', lockerBrand(item.bboxRebrandCategory));
  const grams = item.weightInGrams;
  const dimensions = clean(item.dimensionsInCm, 100);
  const dimensionMatch = dimensions.match(/^(\d+(?:\.\d+)?)cm x (\d+(?:\.\d+)?)cm x (\d+(?:\.\d+)?)cm$/);
  return { status: current?.status ?? 'unknown', ...(current ? { current_stage: current.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null, ...(latest.time ? {} : { last_update_local: latest.local_time }),
    ...(current && !['delivered', 'returned', 'ready_for_pickup'].includes(current.stage) && item.retourOrBackToSender !== true
      ? estimateOf(item) : { expected_delivery: null }),
    ...(typeof grams === 'number' && Number.isFinite(grams) && grams > 0 ? { weight_kg: grams / 1000 } : {}),
    ...(dimensionMatch && dimensionMatch.slice(1).every((value) => Number(value) > 0)
      ? { dimensions_text: `${dimensionMatch.slice(1).join(' × ')} cm` } : {}),
    ...(service ? { service_name: service } : {}),
    ...importCharges(item),
    // bpost's tracker says "Signature required" until the parcel is delivered.
    ...(item.signatureRequired === true && !['delivered', 'returned'].includes(current?.stage ?? '') ? { signature_required: true } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...(hours ? { pickup_hours: hours } : {}),
    ...(isRecord(item.latestAvailableTime) ? collectByDay(current?.stage, item.latestAvailableTime.day) : {}),
    ...receiverOf(recipient),
    ...(left ? { delivery_note: left } : {}),
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(recipientCountry ? { destination_country: recipientCountry } : {}),
    ...(canonical ? { canonical_tracking_number: canonical } : {}),
    ...(international ? { international_tracking_number: international } : {}),
    ...partnerOf(item, canonical),
    events: events.slice(0, 100) };
}
