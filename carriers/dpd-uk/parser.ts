import { DateTime } from 'luxon';
import type { Stage } from '../../generated/catalog.js';
import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { dpdParcelNumber } from '../../core/detection/dpd.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, SchemaError } from '../../core/errors/index.js';
import { courierFields, sinceLastMove } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { unreadEstimates } from '../../core/result/unread.js';
import { windowEstimate } from '../../core/result/window.js';
import { languageStageStatus } from '../../core/status/index.js';
import { explicitOffsetTime, isoTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { dpdNetworkZone, recorderPlace } from './clock.js';
import { classifyDpdUkWording, COLLECTED } from './status.js';
import { dpdUkWording, driverIn, isDpdUkNotice, signerIn, withoutNames } from './wording.js';

export const PROVIDER = 'DPD UK';

/**
 * The fourteen-digit parcel number, with or without its check character, or ten digits: a
 * ten-digit parcel number, or the ten digits that follow a fourteen-digit number's four-digit
 * prefix, which the reference lookup resolves to the parcel too.
 */
export function normalizeDpdUkNumber(raw: string): string {
  const typed = normalizeTrackingNumber(raw);
  const number = /^\d{10}$/.test(typed) ? typed : dpdParcelNumber(typed);
  if (!number) throw new InvalidInputError(PROVIDER, 'DPD UK requires a fourteen-digit parcel number, with or without its check character, or ten digits');
  return number;
}

// The public client displays spaced digits followed by the printed check
// character, which is a digit for about one parcel in four. A ten-digit parcel
// number, which is also its consignment's, shows in groups of four, three and
// three with no check character.
function parcelNumber(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 64) return null;
  const compact = value.replace(/\s/g, '').toUpperCase();
  const match = /^(\d{14})[0-9A-Z]?$/.exec(compact) ?? /^(\d{10})$/.exec(compact);
  return match?.[1] ?? null;
}

/** Whether a reply's parcel number is the one asked for: whole, or ten digits ending a fourteen-digit one. */
function isParcel(value: unknown, number: string): boolean {
  const parcel = parcelNumber(value);
  if (parcel === null) return false;
  return parcel === number || (number.length === 10 && parcel.length === 14 && parcel.slice(4) === number);
}

/** Resolve one exact parcel, keeping its issued code opaque and lookup-local. */
export function parseDpdUkReference(payload: unknown, number: string): string {
  if (!isRecord(payload) || !Array.isArray(payload.data) || payload.data.length > 100) throw new SchemaError(PROVIDER);
  if (!payload.data.length) throw new IndeterminateError(PROVIDER, 'DPD UK returned no matching parcel');
  if (!payload.data.every(isRecord)) throw new SchemaError(PROVIDER);
  // Ten digits may name the parcels of several prefixes: only one of them is the parcel asked for.
  const matches = payload.data.filter(row => isParcel(row.parcelNumber, number));
  if (number.length === 10 && matches.length > 1) throw new IndeterminateError(PROVIDER, 'DPD UK returned several parcels for these digits');
  if (matches.length !== 1 || (number.length === 14 && payload.data.length !== 1)) {
    throw new SchemaError(PROVIDER, 'DPD UK returned a different or ambiguous parcel');
  }
  const code = matches[0]!.parcelCode;
  if (typeof code !== 'string' || !/^[A-Za-z0-9*_-]{1,128}$/.test(code)) throw new SchemaError(PROVIDER, 'DPD UK returned an invalid parcel handle');
  return code;
}

export function isDpdUkReferenceAbsent(payload: unknown): boolean {
  return isRecord(payload) && !Object.hasOwn(payload, 'data') && isRecord(payload.error)
    && payload.error.statusCode === 404 && payload.error.error === 'Not Found'
    && payload.error.message === 'Your reference number could not be found';
}

export function validateDpdUkParcel(payload: unknown, number: string, code: string): Record<string, unknown> {
  if (!isRecord(payload) || !isRecord(payload.data) || !isParcel(payload.data.parcelNumber, number)
    || payload.data.parcelCode !== code) throw new SchemaError(PROVIDER, 'DPD UK returned a different parcel');
  return payload.data;
}

// A parcel its sender hands in at a Pickup shop: the order record of a label that waits for it, and
// the drop-off. The account that booked such a label did not send it; on a return or donation label
// it is the recipient.
const HANDED_IN = new Set([
  "we've received your order details, and we're expecting your parcel shortly",
  'your parcel has been dropped off at a dpd pickup shop',
]);

// On such a label, a return's or a donation's, the account that booked it is the one DPD UK calls the sender:
// before a depot has the parcel, its way "back to the sender" is its way there.
const BACK_TO_SENDER = "we have your parcel and it's on its way back to the sender";
const BEFORE_DEPOT: ReadonlySet<string | undefined> = new Set([undefined, 'registered', 'accepted']);
// DPD's first custody: the driver's collection from the sender. After a drop-off at a Pickup shop it is the
// collection from the shop, on the way.
const TO_DEPOT = "we have your parcel and it's on its way to our depot";

// The day the recipient chose, which a later round, collection, return or cancellation overtakes. The hour it can add
// is left out: the day is what the parcel is expected on.
const REQUESTED_DAY = /^as requested, your parcel will now be delivered on [a-z]{3} (\d{1,2}) ([a-z]+) (\d{4})(?: at (?:[01]?\d|2[0-3]):[0-5]\d)?$/;
const OVERTAKING: ReadonlySet<string | undefined> = new Set(['delivered', 'out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'exception', 'returned']);

// The round's notice, "Your parcel will be with you today between 10:14 and 11:14", which drops its hour once the round is
// over, and the next round a missed one names, "… but we'll be back Wed 28 October with your parcel", without a year.
const ROUND = /^your parcel will be with you today(?: between (\d{1,2}:\d{2}) and (\d{1,2}:\d{2}))?$/;
const NEXT_ROUND = /\bwe'll be back [a-z]{3} (\d{1,2}) ([a-z]+) with your parcel$/;
// Notices that put the day stated before them in doubt: a delay, another day chosen without naming it, a Pickup shop.
const DELAYED = /^(?:there has been a delay with your delivery|there is a delay with your parcel from(?: .{1,80})?)$/;
const DAY_MOVED = /^(?:the parcel will now be delivered on an alternative date as requested|as requested, your parcel will now be delivered to your dpd pickup shop)$/;
// Where a parcel is no longer expected, whatever its scans said before.
const PAST_ESTIMATE: ReadonlySet<string | undefined> = new Set(['delivered', 'ready_for_pickup', 'exception', 'returned']);
// Where a parcel has left its last round, whose driver is no longer the recipient's.
const MOVED_ON: ReadonlySet<string> = new Set(['accepted', 'in_transit', 'customs']);

const dayOf = (text: string): DateTime => DateTime.fromFormat(text, 'd MMMM yyyy', { locale: 'en', zone: 'UTC' });
const dayOfScan = (day: string): DateTime => DateTime.fromISO(day, { zone: 'UTC' });

/**
 * The estimate the newest scans state, newest first: the round's hour or day, the next round's day or the day the
 * recipient chose. Undefined when they take back the day stated before them, which the reply can still hold: a failed
 * round, another day chosen without naming it, a Pickup shop.
 */
function statedEstimate(events: readonly CarrierEvent[]): string | null | undefined {
  let moved = false;
  for (const event of events) {
    if (event.stage_source === 'none') continue;
    const sentence = event.description!.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
    // The scan's day on its own clock.
    const scanned = /^\d{4}-\d{2}-\d{2}/.exec(event.local_time ?? event.time ?? '')?.[0];
    const round = ROUND.exec(sentence);
    if (round) {
      const at = (hour: string | undefined) => hour ? `${scanned} ${hour.padStart(5, '0')}` : scanned;
      return scanned && !moved ? windowEstimate(at(round[1]), at(round[2])).expected_delivery : null;
    }
    const next = NEXT_ROUND.exec(sentence);
    if (next && scanned) {
      const day = dayOf(`${next[1]} ${next[2]} ${scanned.slice(0, 4)}`);
      if (!day.isValid) return null;
      // January, named in December, and 31 December, named after midnight on 1 January, are in the scan's next year and
      // the one before. A day just gone is over.
      const ahead = day.diff(dayOfScan(scanned), 'days').days;
      const named = day.plus({ years: ahead < -180 ? 1 : ahead > 180 ? -1 : 0 }).toISODate()!;
      return named < scanned ? undefined : named;
    }
    const requested = REQUESTED_DAY.exec(dpdUkWording(event.description!));
    if (requested) {
      const day = dayOf(`${requested[1]} ${requested[2]} ${requested[3]}`);
      return day.isValid ? day.toISODate() : null;
    }
    if (event.stage === 'failed_attempt' || DAY_MOVED.test(dpdUkWording(event.description!))) return undefined;
    if (OVERTAKING.has(event.stage) || DELAYED.test(dpdUkWording(event.description!))) return null;
    moved ||= event.stage !== undefined;
  }
  return null;
}

/** The day the reply itself holds, which DPD's page shows with a delay in the area, an instant on London's clock: from the newest scan's day on. */
function namedDay(value: unknown, newest: CarrierEvent): string | null {
  const instant = typeof value === 'string' ? explicitOffsetTime(value.trim()) : null;
  const day = instant ? DateTime.fromMillis(instant.timestamp, { zone: 'Europe/London' }).toISODate()!
    : typeof value === 'string' ? /^\d{4}-\d{2}-\d{2}(?=T|$)/.exec(value.trim())?.[0] : undefined;
  const scanned = (newest.local_time ?? newest.time ?? '').slice(0, 10);
  return day && dayOfScan(day).isValid && day >= scanned ? day : null;
}

/**
 * DPD's group tracking service gives the scans of DPD's own network with
 * London's offset, at the wall clocks this feed shows. The sender's data
 * record, under the account's display name or `Sender`, comes from the same
 * UK system. A DPD network abroad keeps its country's clock (`dpdNetworkZone`),
 * and a partner's scans the clock of the place their row names (`recorderPlace`).
 */
function onUkClock(recorder: string, sender: string): boolean {
  return recorder === 'DPD' || recorder === 'Sender' || (sender !== '' && recorder === sender);
}

/** The UK network under its other names, and a Pickup shop's drop-off, which comes before DPD UK's collection. */
const UK_NETWORK = /^dpd (?:local|online|pickup shop)$/i;

/** A wall clock's instant in a zone, unless the clocks skip it when summer time starts. */
function zonedTime(local: string, zone: string): string | undefined {
  const placed = isoTime(local, zone);
  return placed?.iso.startsWith(local) ? placed.iso : undefined;
}

type ClockFields = Partial<Pick<CarrierEvent, 'time' | 'local_time' | 'time_zone' | 'time_zone_basis' | 'provider_time_text'>>;

/**
 * A row's clock: on London's for the UK system's records, the `order` record under any name among them, and on the
 * country's of a DPD network abroad that names it.
 */
function clockFields(clock: string, recorder: string, sender: string, order: boolean): ClockFields {
  const shape = /^(\d{4}-\d{2}-\d{2})[ T]((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(Z|[+-]\d{2}:?\d{2})?$/.exec(clock);
  if (!shape) return { provider_time_text: clock };
  const iso = `${shape[1]}T${shape[2]}${shape[3] ?? ''}`;
  if (!DateTime.fromISO(iso, { zone: 'UTC', setZone: true }).isValid) return { provider_time_text: clock };
  if (!shape[3]) {
    const local = `${shape[1]}T${shape[2]}`;
    if (onUkClock(recorder, sender)) {
      const time = zonedTime(local, 'Europe/London');
      return time ? { time } : { local_time: local };
    }
    const home = order || UK_NETWORK.test(recorder);
    const zone = home ? 'Europe/London' : dpdNetworkZone(recorder);
    const time = zone ? zonedTime(local, zone) : undefined;
    // A network abroad lends its country's clock to the scans of a partner company beside it, which name no place.
    return time ? { time, local_time: local, time_zone: zone!, time_zone_basis: home ? 'carrier' : 'place' } : { local_time: local };
  }
  const offset = /[+-](\d{2}):?(\d{2})$/.exec(iso);
  if (offset && (Number(offset[1]) > 14 || Number(offset[2]) > 59 || (Number(offset[1]) === 14 && Number(offset[2]) !== 0))) {
    return { provider_time_text: clock };
  }
  const instant = explicitOffsetTime(iso);
  return instant ? { time: instant.iso } : { provider_time_text: clock };
}

/** The network abroad a parcel goes on with and its number there, when the reply's link to that network's tracker carries the number. */
function partnerLeg(references: unknown, number: string): Pick<CarrierResult, 'delivery_carrier' | 'delivery_tracking_number'> {
  const legs = (Array.isArray(references) ? references : []).filter(isRecord).flatMap(row => {
    const reference = clean(row.carrierRef, 64).toUpperCase();
    const link = clean(row.carrierURL, 500);
    const carrier = carrierIdFromPartner(clean(row.carrierName, 80), link);
    const linked = URL.canParse(link) && [...new URL(link).searchParams.values()].some(value => value.toUpperCase() === reference);
    return carrier && carrier !== 'dpd-uk' && linked && reference !== number && /^[A-Z0-9]{8,40}$/.test(reference)
      ? [{ delivery_carrier: carrier, delivery_tracking_number: reference }] : [];
  });
  return legs.length === 1 ? legs[0]! : {};
}

/** Events have no identity field; the adapter reads them under the exact validated detail handle. */
export function parseDpdUkHistory(detailPayload: unknown, historyPayload: unknown, raw: string, code: string): CarrierResult {
  const number = normalizeDpdUkNumber(raw);
  const detail = validateDpdUkParcel(detailPayload, number, code);
  if (!isRecord(historyPayload) || !Array.isArray(historyPayload.data) || historyPayload.data.length > 1000) throw new SchemaError(PROVIDER);
  if (!historyPayload.data.length) throw new IndeterminateError(PROVIDER, 'DPD UK returned no parcel history');
  // The account that booked the parcel: the shop whose name the page shows.
  const sender = isRecord(detail.shipperDetails) ? clean(detail.shipperDetails.customerDisplayName, 120) : '';
  // The official page renders these rows newest first. Do not reorder uncertain clocks.
  const events: CarrierEvent[] = historyPayload.data.map(row => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER);
    if ((row.parcelNumber !== undefined && !isParcel(row.parcelNumber, number))
      || (row.parcelCode !== undefined && row.parcelCode !== code)) throw new SchemaError(PROVIDER, 'DPD UK returned a different scan identity');
    const description = clean(row.eventText, 1000);
    const clock = clean(row.eventDate, 64);
    if (!description || !clock || typeof row.eventDate !== 'string' || row.eventDate.length > 64) throw new SchemaError(PROVIDER, 'DPD UK returned an incomplete scan');
    const classification = classifyDpdUkWording(description);
    // `eventLocation` names the network or the sender that recorded the scan, and only a partner's scans abroad by place.
    const recorder = clean(row.eventLocation, 120);
    const order = classification.stage === 'registered';
    const location = order || recorder === sender ? null : recorderPlace(recorder);
    return { description, ...(location ? { location } : {}), ...clockFields(clock, recorder, sender, order),
      ...(classification.source !== 'none' ? { stage: classification.stage, stage_source: classification.source } : {}) };
  });
  let handedIn = false;
  let outbound = false;
  let received = false;
  for (const event of [...events].reverse()) {
    const wording = dpdUkWording(event.description!);
    if (handedIn && wording === BACK_TO_SENDER) {
      Object.assign(event, { stage: 'in_transit', stage_source: 'carrier_map' });
      outbound = true;
    } else if (wording === TO_DEPOT && !received) {
      Object.assign(event, { stage: 'accepted', stage_source: 'carrier_map' });
      break;
    } else if (!BEFORE_DEPOT.has(event.stage)) break;
    handedIn ||= HANDED_IN.has(wording);
    received ||= event.stage === 'accepted';
  }
  let ready = false;
  for (const event of [...events].reverse()) {
    if (ready && dpdUkWording(event.description!) === COLLECTED) Object.assign(event, { stage: 'delivered', stage_source: 'carrier_map' });
    ready ||= event.stage === 'ready_for_pickup';
  }
  // An order record filed once DPD has the parcel moves nothing: it keeps the stage the parcel had.
  let held: string | undefined;
  for (const event of [...events].reverse()) {
    if (held && event.stage === 'registered') Object.assign(event, { stage: held, stage_source: 'none' });
    else if (event.stage !== 'registered' && (held || event.stage !== 'exception')) held = event.stage ?? held;
  }
  const seen = new Set<string>();
  const retained = events.filter(event => {
    const key = JSON.stringify(event);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  }).slice(0, 100);
  const latest = retained[0]!;
  // A parcel handed in by its sender names none: null drops the account an earlier check named.
  handedIn = events.some(event => HANDED_IN.has(dpdUkWording(event.description!)));
  const summary = clean(detail.trackingStatusCurrent, 1000);
  const summaryWording = dpdUkWording(withoutNames(summary));
  // The summary restates the newest scan with its time: it takes that scan's stage, which the history
  // around it settles, as the driver's collection that the summary's words alone read as on the way.
  const restated = latest.stage && summaryWording === dpdUkWording(withoutNames(latest.description!));
  const summaryClassification = restated
    ? { stage: latest.stage as Stage, source: latest.stage_source ?? 'carrier_map' }
    : outbound && summaryWording === BACK_TO_SENDER ? { stage: 'in_transit' as Stage, source: 'carrier_map' } : classifyDpdUkWording(summary);
  // The summary turns to a bare "In transit" on the shipping day while the newest scan is still the order record, which
  // says DPD has not received the parcel; the collection comes hours later. The scan's stage and words stand until then.
  // A summary that names a scan, such as the collection with its time, keeps its own reading.
  const ahead = latest.stage === 'registered' && /^in transit$/i.test(summary.trim());
  // A notice, as the day the recipient chose, moves nothing: the parcel keeps the stage of the newest scan that has one of its own.
  const staged = retained.find(event => event.stage && event.stage_source !== 'none');
  const kept = staged ? { stage: staged.stage as Stage, source: staged.stage_source ?? 'carrier_map' } : null;
  const current = summary && !ahead && !(kept && summaryClassification.source === 'none' && (restated || isDpdUkNotice(summary))) ? summaryClassification
    : kept ?? classifyDpdUkWording(latest.description!);
  const past = current.source !== 'none' && PAST_ESTIMATE.has(current.stage);
  const stated = past ? undefined : statedEstimate(retained);
  const named = stated === undefined ? null : namedDay(detail.estimatedDeliveryDate, latest);
  const estimate = stated ?? named;
  const issue = isRecord(detail.issueDetails) ? detail.issueDetails : {};
  const signer = current.stage !== 'delivered' ? '' : clean(signerIn(retained.find(event => event.stage === 'delivered')?.description ?? '') || signerIn(summary), 120);
  // The driver of the round: the summary names them while they are on it, and a missed round's scan after it.
  const drivers = [...(current.source !== 'none' && MOVED_ON.has(current.stage) ? [] : [summary]), ...sinceLastMove(retained).map(event => event.description!)];
  // On a parcel its sender hands in, a return among them, the reply does not say which side its consumer is.
  const consumer = isRecord(detail.consumer) && !handedIn ? detail.consumer : {};
  const receiver = clean(consumer.name, 160);
  const consignment = clean(detail.consignmentNumber, 40);
  const address = [clean(consumer.address, 300), clean(consumer.postcode, 32)].filter(Boolean).join('\n');
  return { status: current.source !== 'none' ? languageStageStatus(current.stage) : 'unknown',
    ...(current.source !== 'none' ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    last_status_text: (!ahead && summary) || latest.description, last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(handedIn ? { sender_name: null } : sender ? { sender_name: sender } : {}),
    ...(receiver ? { receiver_name: receiver } : {}), ...(address ? { receiver_address: address } : {}), ...(signer ? { signed_by: signer } : {}),
    ...courierFields(drivers.map(sentence => ({ name: driverIn(sentence) }))),
    ...partnerLeg(detail.partnerRef, number), ...(/^\d{10}$/.test(consignment) ? { shipment_number: consignment } : {}),
    ...(estimate ? { expected_delivery: estimate } : stated === undefined && !past ? { expected_delivery_withdrawn: true } : {}),
    ...(past ? {} : unreadEstimates({ estimatedDeliveryDate: named ? null : detail.estimatedDeliveryDate, 'issueDetails.issueDelayDays': issue.issueDelayDays })),
    ...(current.stage === 'delivered' && latest.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}), events: retained };
}
