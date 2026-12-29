import { DateTime } from 'luxon';
import { dpdParcelNumber } from '../../core/detection/dpd.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectByDay } from '../../core/result/pickup.js';
import { dayHours, pickupHours, pointTimeZone, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { listsNewestFirst } from '../../core/result/order.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { countryCode, countryTimeZone, explicitOffsetTime, mislabeledLocalTime, mislabeledWallTime, type ParsedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import type { ClassifiedStatus, Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { countryName } from '../../places/trackingLocation.js';
import { isPostnordPlacelessName } from './identity.js';
import { classifyPostnordStatus, isPostnordAdministrativeEvent, isPostnordStored } from './status.js';

// A consignment's own id: a GS1 Global Shipment Identification Number, 17 digits.
const GSIN = /^\d{17}$/;

export function normalizePostnordNumber(raw: string): string {
  const number = raw.toUpperCase().replace(/[\s.-]/g, '');
  // A DPD parcel number PostNord delivers, typed with the letter its label prints after it, is
  // asked by its fourteen digits, the shipment id PostNord answers with.
  const dpd = /^\d{14}[A-Z]$/.test(number) ? dpdParcelNumber(number) : null;
  if (dpd) return dpd;
  if (!/^\d{10,20}$/.test(number) && !/^\d{11}SE$/.test(number) && !isValidS10TrackingNumber(number)) {
    throw new InvalidInputError('PostNord', 'PostNord requires a numeric or postal tracking number');
  }
  return number;
}

/** The milestones EN_ROUTE covers, from the sender's drop-off to the delivery in progress, one that failed included. */
const EN_ROUTE_STAGES = new Set(['accepted', 'in_transit', 'customs', 'out_for_delivery', 'failed_attempt']);
/** The states under which the page shows the estimated day: "Estimated 2 days left" and "Estimated delivery today". */
const DAY_STATES: ReadonlySet<string> = new Set(['ESTIMATED_DELIVERY_DAYS', 'DELIVERY_TODAY']);

/**
 * The scan that made the parcel available at its service point, while it waits
 * there or once it is collected there: the delivery, scanned at that same point,
 * came right after it. A parcel taken back out for delivery has a movement between.
 */
function atPickupPoint(stage: string | undefined, history: readonly CarrierEvent[]): CarrierEvent | undefined {
  // An item put in store is at a depot, whatever stage it keeps.
  const events = history.filter((event) => event.stage_source !== 'none');
  if (stage === 'ready_for_pickup') return events.find((event) => event.stage === 'ready_for_pickup');
  if (stage !== 'delivered') return undefined;
  const index = events.findIndex((event) => event.stage !== 'delivered');
  const ready = events[index];
  return index > 0 && ready?.stage === 'ready_for_pickup' && ready.location
    && events.slice(0, index).every((event) => event.location === ready.location) ? ready : undefined;
}

/**
 * The service point's name, then its street and "postcode town", from the point
 * record the tracking widget shows under a parcel ready for pickup. Without that
 * record the scan's name stands alone.
 */
function pickupPoint(raw: unknown, scanned: string): string {
  const point = isRecord(raw) ? raw : {};
  const address = isRecord(point.address) ? point.address : {};
  const name = clean(point.name, 160);
  if (!name) return scanned;
  const street = clean(address.street, 120);
  const town = clean(address.city, 80);
  return street && town ? [name, street, [clean(address.postalCode, 16), town].filter(Boolean).join(' ')].join('\n') : name;
}

const WEEKDAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

/** The week the widget lists under the point: a day has its openings (`spans`), or `open: false` when it is closed. */
function pointHours(raw: unknown, country: string | null, readAt: Date): PickupHours | null {
  if (!isRecord(raw) || !Array.isArray(raw.openingHours)) return null;
  const listed = raw.openingHours.filter(isRecord);
  const week = WEEKDAYS.map((weekday): DayHours | null => {
    const entries = listed.filter(({ day }) => clean(day, 16).toUpperCase() === weekday);
    if (entries.length !== 1) return null;
    const { open, spans } = entries[0]!;
    if (open === false) return [];
    return Array.isArray(spans) && spans.length
      ? dayHours(spans.map((span) => isRecord(span) ? [span.openTime, span.closeTime] : [null, null])) : null;
  });
  // Seven days closed are a point without hours.
  if (!week.some((day) => day?.length)) return null;
  const postcode = isRecord(raw.address) ? raw.address.postalCode : null;
  return pickupHours({ time_zone: pointTimeZone(country, postcode), read_at: readAt.toISOString(), week });
}

/**
 * Whether the sender booked "Signature Assurance", PostNord's "receipt required": the parcel is not left at the
 * address without one. "Attended" asks for a person there, not for a signature.
 */
function signatureBooked(services: unknown): boolean {
  return Array.isArray(services) && services.some((service) => isRecord(service) && /^signature assurance$/i.test(clean(service.name, 80)));
}

/** The recipient's name, then their street and "postcode town". */
function receiverOf(receiver: unknown): Pick<CarrierResult, 'receiver_name' | 'receiver_address'> {
  const address = isRecord(receiver) && isRecord(receiver.address) ? receiver.address : {};
  const name = clean(address.name, 160);
  const lines = [clean(address.street, 160), [clean(address.postCode, 16), clean(address.city, 80)].filter(Boolean).join(' ')].filter(Boolean);
  return { ...(name ? { receiver_name: name } : {}), ...(lines.length ? { receiver_address: lines.join('\n') } : {}) };
}

/**
 * A day PostNord writes as an instant, midnight or noon of the recipient's country: its page shows the reader's
 * own day for it, so a Danish 8 September comes as 7 September, 22:00 UTC.
 */
function statedDay(value: unknown, country: string | null): string | null {
  const time = explicitOffsetTime(value);
  const zone = countryTimeZone(country) ?? POSTNORD_CLOCK;
  return time ? DateTime.fromMillis(time.timestamp, { zone }).toISODate() : null;
}

/** PostNord's own countries. */
const POSTNORD_COUNTRIES = new Set(['SE', 'DK', 'NO', 'FI']);
const WHOLE_MINUTE_UTC = /T\d{2}:\d{2}:00(?:\.0{1,9})?Z$/;

/** PostNord's own clock, which it takes a relayed scan's for. */
const POSTNORD_CLOCK = 'Europe/Stockholm';
const DROPPED_OFF = /^the shipment item has been dropped off by sender\.?$/i;

/** The digits a relayed scan's own clock showed, and the country it stands in. */
interface RelayedScan { country: string; wall: string }

/**
 * A scan PostNord has by EDI, to the minute under a Z, whose instant is not the labelled one: a scan it gives
 * a country and no place (`locationType` UNDEF), or a terminal's (`HUB`). Null when the label holds.
 *
 * Letter mail's scans (`OTHER`, and the sender's drop-off) keep the digits of their country's wall clock: Poczta
 * Polska's posting at 08:23 UTC came as 10:23Z, a Danish item's transport at 03:09 and 03:12 UTC as 05:09Z and
 * 05:12Z, and an airport letter terminal's scans were answered before their labelled time. So does every scan of such
 * a terminal, whatever its code: bpost's record of the arrival and the departure there has these digits at `+01:00`.
 *
 * The others had their wall clock taken for Sweden's and turned to UTC. That is the instant wherever the clock is
 * Sweden's: Deutsche Post's scans have the minute of its own tracker's, and no parcel terminal's scan was ever
 * answered before it. Elsewhere it is off by the hours between the two: Chunghwa Post's 09:00 in Taipei comes as
 * 08:00Z, and a scan at Vantaa an hour after the loading it is.
 *
 * The post that delivers abroad has every scan turned the same way: in China the label is hours after the scan.
 * With no destination, a foreign post's scan stays as labelled.
 */
function relayedScan(raw: Record<string, unknown>, rawTime: string, code: string, description: string,
  { origin, destination }: { origin: string | null; destination: string | null }): RelayedScan | null {
  const location = isRecord(raw.location) ? raw.location : null;
  const country = location ? clean(location.countryCode, 8) : '';
  if (!location || !WHOLE_MINUTE_UTC.test(rawTime)) return null;
  const digits = mislabeledWallTime(rawTime);
  if (!digits) return null;
  const place = clean(location.name, 160);
  const swedish = (scanned: string): RelayedScan | null => {
    const wall = DateTime.fromISO(rawTime, { setZone: true }).setZone(POSTNORD_CLOCK).toISO({ includeOffset: false });
    return wall ? { country: scanned, wall } : null;
  };
  // A foreign post's scan PostNord places in no country ("999") and no named place had the sender's wall clock taken for
  // Sweden's: a Ukrainian item's departure steps at 16:18, 15:05 and 05:09 under a Z came an hour after Ukrposhta's own
  // scan, and a Polish or a German item's label is Poczta Polska's or DHL's instant.
  if (country === '999' && !place) return origin && destination && !POSTNORD_COUNTRIES.has(origin) ? swedish(origin) : null;
  if (!/^[A-Z]{2}$/.test(country)) return null;
  const own = POSTNORD_COUNTRIES.has(country);
  const letter = code === 'OTHER' || DROPPED_OFF.test(description);
  if (place) {
    if (location.locationType !== 'HUB' || !own) return null;
    if (/\bBREVTERMINAL\b/i.test(place)) return { country, wall: digits };
  } else {
    if (location.locationType !== 'UNDEF' || !(own || destination)) return null;
    if (!own && country === destination) return swedish(country);
    if (letter || !destination || !POSTNORD_COUNTRIES.has(destination) || (own && country !== destination)) return { country, wall: digits };
  }
  return swedish(country);
}

export function parsePostnord(payload: unknown, number: string, readAt = new Date()): CarrierResult {
  const asked = normalizePostnordNumber(number);
  // A DPD parcel number typed with a check digit after it is answered by its fourteen digits alone. The whole number is
  // asked all the same: PostNord has numbers of its own of that length.
  const dpd = dpdParcelNumber(asked);
  const requested = dpd && isRecord(payload) && payload.actualReturnedId === dpd ? dpd : asked;
  // `actualReturnedId` repeats the number asked. `shipmentId` is the consignment's own id: the number itself for
  // a single parcel, a 17-digit GSIN when the sender booked a consignment, whose parcels carry their SSCCs.
  if (!isRecord(payload) || typeof payload.shipmentId !== 'string' || !/^[0-9A-Z]{8,35}$/.test(payload.shipmentId)
    || payload.actualReturnedId !== requested
    || !Array.isArray(payload.items) || payload.items.length > 100 || !payload.items.every(isRecord)) {
    throw new SchemaError('PostNord', 'PostNord returned a different shipment or an unsupported shipment reference');
  }
  const matches = payload.items.filter((item) => item.itemId === requested);
  // A consignment asked by its GSIN is read through its parcel when it has only one.
  if (!matches.length && GSIN.test(requested) && payload.shipmentId === requested && payload.items.length === 1) {
    matches.push(payload.items[0]!);
  }
  // The GSIN of several parcels names none of them: each keeps its own number and scans.
  if (!matches.length && GSIN.test(requested) && payload.shipmentId === requested && payload.items.length > 1) {
    throw new IndeterminateError('PostNord', 'PostNord returned several parcels for the consignment', { reason: 'several_parcels' });
  }
  if (matches.length !== 1) throw new SchemaError('PostNord', 'PostNord did not return one matching item');
  const item = matches[0]!;
  if (!isRecord(item.status) || !clean(item.status.code, 64) || !Array.isArray(item.events) || item.events.length > 500) {
    throw new SchemaError('PostNord');
  }
  const destination = isRecord(payload.receiver) && isRecord(payload.receiver.address)
    && typeof payload.receiver.address.countryCode === 'string' && /^[A-Z]{2}$/.test(payload.receiver.address.countryCode)
    ? payload.receiver.address.countryCode : null;
  // The sender's country, which a postal number ends with.
  const origin = isValidS10TrackingNumber(requested) ? requested.slice(-2) : null;
  const rows: { raw: Record<string, unknown>; description: string; code: string; labelled: ParsedTime;
    wall: (RelayedScan & { time: ParsedTime | null }) | null }[] = [];
  for (const raw of item.events) {
    if (!isRecord(raw)) throw new SchemaError('PostNord', 'PostNord returned an incomplete scan row');
    const description = clean(raw.eventDescription, 500);
    const code = clean(raw.status, 64);
    const rawTime = clean(raw.eventTime, 64);
    const labelled = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/.test(rawTime)
      ? explicitOffsetTime(rawTime) : null;
    if (!description || !code || !labelled) throw new SchemaError('PostNord', 'PostNord returned a scan without valid wording, code or offset timestamp');
    // These confirmed notices describe messages or recipient choices rather
    // than parcel movement. A notification "delivered" is not a delivery scan.
    if (isPostnordAdministrativeEvent(code, description)) continue;
    const scan = relayedScan(raw, rawTime, code, description, { origin, destination });
    const zone = scan ? countryTimeZone(scan.country) : null;
    const time = scan && zone ? mislabeledLocalTime(scan.wall, zone) : null;
    // A clock that agrees with the label leaves it.
    rows.push({ raw, description, code, labelled, wall: scan && time?.timestamp !== labelled.timestamp ? { ...scan, time } : null });
  }
  // The same relayed scan can also come labelled with its instant, its wall
  // clock's offset earlier: that row keeps its label, and the two are one scan.
  const relayed = ({ code, description, wall }: (typeof rows)[number], timestamp: number) =>
    `${code}\u0000${description}\u0000${wall?.country}\u0000${timestamp}`;
  const walls = new Set(rows.flatMap((row) => (row.wall?.time ? [relayed(row, row.wall.time.timestamp)] : [])));
  const scans: { event: CarrierEvent; timestamp: number; country: string | null; mapped?: ClassifiedStatus }[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const { raw, description, code, labelled, wall } = row;
    const instant = wall && walls.has(relayed(row, labelled.timestamp));
    const time = wall && !instant ? wall.time : labelled;
    // A country of several clocks keeps the wall clock; it orders by its digits.
    const local = wall && !instant && !time ? wall.wall : null;
    const name = isRecord(raw.location) ? clean(raw.location.name, 160) : '';
    const location = isPostnordPlacelessName(name) ? '' : name;
    const timestamp = time?.timestamp ?? labelled.timestamp;
    const key = `${time ? timestamp : local}\u0000${code}\u0000${description}\u0000${location}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = classifyPostnordStatus(code, description);
    const country = isRecord(raw.location) && /^(?!ZZ)[A-Z]{2}$/.test(String(raw.location.countryCode)) ? countryCode(raw.location.countryCode) : null;
    scans.push({ timestamp, mapped, country, event: { ...(time ? { time: time.iso } : { local_time: local! }), description, provider_code: code,
      ...(location ? { location } : {}), ...(mapped ? { stage: mapped.stage } : {}) } });
  }
  if (!scans.length) throw new IndeterminateError('PostNord', 'PostNord returned no shipment history');
  // The endpoint's ascending history is displayed newest first by the widget.
  // Compare instants rather than ISO text so mixed offsets stay in order.
  if (listsNewestFirst(scans.map(({ event }) => event)) === false) scans.reverse();
  scans.sort((a, b) => b.timestamp - a.timestamp);
  // Oldest first, so that an item put in store twice keeps its stage twice; with no scan before, it is PostNord's to move.
  for (let index = scans.length - 1; index >= 0; index -= 1) {
    const scan = scans[index]!;
    if (!isPostnordStored(scan.event.provider_code!, scan.event.description!)) continue;
    scan.mapped = scans.slice(index + 1).find((older) => older.mapped)?.mapped ?? { status: 'in_transit', stage: 'in_transit' };
    Object.assign(scan.event, { stage: scan.mapped.stage, stage_source: 'none' });
  }
  const events = scans.map((scan) => scan.event);
  const code = clean(item.status.code, 64);
  // The item stays RETURNED once its return is delivered: the scans from the return on are the way back, and a
  // delivery among them is the sender's.
  const returnedAt = code === 'RETURNED' ? events.map((event) => event.provider_code).lastIndexOf('RETURNED') : -1;
  for (const event of events.slice(0, returnedAt + 1)) {
    Object.assign(event, { provider_leg: 'return', ...(event.stage ? { stage: returnLegStage(event.stage as Stage) } : {}) });
  }
  const back = events.slice(0, returnedAt + 1).some((event) => event.stage === 'returned');
  const header = clean(item.status.header, 500);
  // EN_ROUTE's heading, "The shipment item is under transportation", labels every
  // milestone of the code, a drop-off by the sender among them, and the states
  // of an estimated day: the newest scan names the milestone. STOPPED's, "The shipment item has been stopped during
  // transport", labels a hold for a booked delivery like a real trouble: its
  // scan says which, or a newer one that gives customs as the reason, such as
  // the import charge asked for, and an item put in store keeps the stage it had.
  const heading = header.replace(/\.$/, '');
  const newest = ((code === 'EN_ROUTE' || DAY_STATES.has(code)) && heading === 'The shipment item is under transportation'
    && scans[0]!.mapped && EN_ROUTE_STAGES.has(scans[0]!.mapped.stage))
    || (code === 'STOPPED' && heading === 'The shipment item has been stopped during transport'
      && (scans[0]!.event.provider_code === code || scans[0]!.mapped?.stage === 'customs'))
    || isPostnordStored(code, header)
    ? scans[0]!.mapped : undefined;
  const mapped: ClassifiedStatus | undefined = back ? { status: 'exception', stage: 'returned' } : newest ?? classifyPostnordStatus(code, header);
  const measurements = Array.isArray(item.measurements) ? item.measurements.filter(isRecord) : [];
  const measured = (name: string, units: string[]) => {
    const values = measurements.filter((measurement) => measurement.name === name && typeof measurement.value === 'number'
      && Number.isFinite(measurement.value) && measurement.value > 0 && units.includes(clean(measurement.unit, 16)));
    return values.length === 1 ? values[0]! : null;
  };
  const weight = measured('weight', ['kg', 'g']);
  const dimensions = ['length', 'width', 'height'].map((name) => measured(name, ['cm']));
  const delivery = mapped?.status === 'delivered' ? events.find((event) => event.stage === 'delivered' && event.stage_source !== 'none') : undefined;
  // The portal names the sender, usually the shop.
  const sender = isRecord(payload.sender) ? clean(payload.sender.name, 200) : '';
  const pickupScan = atPickupPoint(mapped?.stage, events);
  const pickup = pickupScan ? pickupPoint(payload.servicePoint, pickupScan.location ?? '') : '';
  const hours = pickup && mapped?.stage === 'ready_for_pickup' ? pointHours(payload.servicePoint, destination, readAt) : null;
  // The country the page shows beside a scan stands for its place where it names none, but is no pickup point.
  for (const { event, country } of scans) if (!event.location && country) event.location = countryName(country, 'en');
  const service = clean(payload.serviceName, 80);
  // The page gives an estimated day under these states alone.
  const information = isRecord(item.deliveryInformation) ? item.deliveryInformation : {};
  const estimate = DAY_STATES.has(code) ? statedDay(information.estimatedTimeOfArrival, destination) : null;
  const pieces = payload.items.map((piece) => (piece as Record<string, unknown>).itemId);
  return { status: mapped?.status ?? 'unknown', ...(mapped ? { current_stage: mapped.stage } : {}),
    last_status_text: (newest ? '' : header) || events[0]!.description, last_update: events[0]!.time ?? null,
    expected_delivery: estimate, ...unreadEstimates(estimate || ['delivered', 'returned'].includes(mapped?.stage ?? '') ? {}
      : { 'items[].deliveryInformation.estimatedTimeOfArrival': information.estimatedTimeOfArrival,
        'items[].deliveryInformation.daysLeft': information.daysLeft }),
    ...(delivery?.time ? { delivered_at: delivery.time } : {}),
    ...(sender ? { sender_name: sender } : {}), ...(pickup ? { pickup_point: pickup } : {}),
    ...(hours ? { pickup_hours: hours } : {}), ...(signatureBooked(payload.additionalServices) ? { signature_required: true } : {}),
    // "Last day to pickup", kept after the collection.
    ...collectByDay(mapped?.stage, statedDay(item.returnDate, destination)), ...(service ? { service_name: service } : {}),
    ...(destination ? { destination_country: destination } : {}), ...receiverOf(payload.receiver),
    ...(weight ? { weight_kg: (weight.value as number) / (weight.unit === 'g' ? 1000 : 1) } : {}),
    ...(dimensions.every(Boolean) ? { dimensions_text: `${dimensions.map((dimension) => dimension!.value).join(' × ')} cm` } : {}),
    ...(GSIN.test(payload.shipmentId) && pieces.every((piece) => typeof piece === 'string' && piece !== payload.shipmentId)
      ? { shipment_number: payload.shipmentId, piece_numbers: pieces as string[] } : {}),
    events: events.slice(0, 100) };
}
