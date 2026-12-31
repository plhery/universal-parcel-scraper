/**
 * DHL Express checkpoint wording. Both the guest mobile API and the public
 * web tracking send DHL's English checkpoint sentences, several of which end
 * with the facility ("Processed at PARIS - FRANCE"), so those are matched on
 * their fixed start. Other wording goes to the shared classifier.
 */
import { classifyWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { countryCode } from '../../core/time/index.js';
import { facilityCountry } from './clock.js';
import { dhlExpressEnglish } from './language.js';

const EXACT: ReadonlyMap<string, Stage> = new Map([
  ['shipment information received', 'registered'],
  // The shipper's further data, such as customs paperwork, joined to the shipment's record.
  ['supplementary information has been received and merged with applicable shipment data', 'registered'],
  ['shipment picked up', 'accepted'],
  ['shipment accepted', 'accepted'],
  // A clearance step without its outcome: the parcel is still in customs.
  ['clearance event', 'customs'],
  // The recipient owes duties or fees, which hold the parcel until they are paid; then they are paid,
  // and the clearance they held up completes next. Paid at another time, they move nothing (`withPayments`).
  ['on hold awaiting for payment of shipment related fees', 'customs'],
  ['payment is received and recorded for shipment related fees', 'customs'],
  ['shipment is in transit to destination', 'in_transit'],
  // Waiting at a facility for the next linehaul or flight: on its way, not held.
  ['scheduled to depart on the next planned movement', 'in_transit'],
  // A delivery booked for a later round, as after a failed attempt: not yet with the courier.
  ['shipment is scheduled for delivery', 'in_transit'],
  // The missed delivery cycle: at the delivery facility, minutes after the parcel arrived and before any round, its
  // delivery put off to a later one. No attempt at the door.
  ['shipment delivery to be re-scheduled.', 'in_transit'],
  // The hand-over to an agent that delivers for DHL, without its code (FD).
  ['forwarded to a third party agent', 'in_transit'],
  ['shipment is out with courier for delivery', 'out_for_delivery'],
  // A problem by its words alone. The history says when it is a pause on the way or a customs hold (`withHolds`).
  ['shipment is on hold', 'exception'],
  // DHL needs more of the consignee's details, such as a fuller address, before it can deliver.
  ['further consignee information needed', 'exception'],
  // DHL waits for a call before a parcel it put on hold moves again.
  ['please contact dhl', 'exception'],
  ['delivered', 'delivered'],
  // The way back to the shipper starts: a delivery after it is the shipper's.
  ['returned to shipper', 'exception'],
]);

const PREFIXES: ReadonlyArray<readonly [string, Stage]> = [
  ['delivery attempted', 'failed_attempt'],
  ['delivery attempt could not be completed', 'failed_attempt'],
  // Held at a DHL facility for the consignee to collect.
  ['awaiting collection by ', 'ready_for_pickup'],
  // A missort: DHL forwards the parcel to the right facility, late.
  ['shipment arrived at incorrect facility', 'exception'],
  // A completed clearance puts the parcel back in transit; one still running stays in customs.
  ['clearance processing complete', 'in_transit'],
  ['clearance processing', 'customs'],
  ['processed for clearance at ', 'customs'],
  ['customs clearance', 'customs'],
  ['processed at ', 'in_transit'],
  ['arrived at dhl sort facility', 'in_transit'],
  ['arrived at dhl delivery facility', 'in_transit'],
  ['shipment has departed from a dhl facility', 'in_transit'],
];

/**
 * DHL's event codes on the unified feed, each seen with the wording above: SA
 * the shipment's acceptance, IC its processing for clearance, CD a clearance
 * step without its outcome, PY the payment of fees during clearance, MS a
 * missort, SM the wait for the next planned movement, CC the wait for the
 * consignee's collection, ND a delivery attempt that could not be completed,
 * RT the return to the shipper, FD the hand-over to a third-party agent that delivers, BA the call for
 * more of the consignee's details, MD the missed delivery cycle, a delivery put off to a later round. They stage a scan whose wording the map does not know, as in another
 * language.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['SA', 'accepted'], ['IC', 'customs'], ['CD', 'customs'], ['PY', 'customs'], ['MS', 'exception'], ['SM', 'in_transit'],
  ['CC', 'ready_for_pickup'], ['ND', 'failed_attempt'], ['RT', 'exception'], ['FD', 'in_transit'], ['BA', 'exception'],
  ['MD', 'in_transit'],
]);

// Some pieces of a multi-piece shipment handed over while others are still on the way, written again
// in the minute the last of them is delivered. It neither delivers the shipment nor moves it back.
const PIECE_DELIVERY = 'partial delivery of one or more pieces of a multi-piece shipment';

// DHL's note that the destination's clearance "may start while the shipment is in transit to the destination", written
// at the destination's facilities from the pickup on, while the parcel can still be in the origin country.
const CLEARANCE_AHEAD = 'customs clearance status updated. note - the customs clearance process may start while the shipment is in transit to the destination.';

// DHL's word, under its code CS, that nothing further comes under the waybill. It says neither where the parcel is nor
// whether it was delivered, and can follow the pickup.
const FINAL_STATUS = 'this is final status for this shipment tracking number.';

// DHL's record, under its code SC, that the service booked for the shipment is now another: a change of the order, while
// the parcel stays at the facility that wrote it.
const SERVICE_CHANGED = 'the requested service for your shipment has been changed.';

/** Whether a checkpoint is the delivery of some of the shipment's pieces, which keeps the stage of the scan before it. */
export function isDhlExpressPieceDelivery(description: string): boolean {
  return description.replace(/\s+/g, ' ').trim().toLowerCase() === PIECE_DELIVERY;
}

/** Whether a checkpoint is the note that clearance may start while the parcel travels, which keeps the stage before it too. */
export function isDhlExpressClearanceAhead(description: string): boolean {
  return description.replace(/\s+/g, ' ').trim().toLowerCase().replace(/\.?$/, '.') === CLEARANCE_AHEAD;
}

/** Whether a checkpoint is DHL's word that nothing further comes under the waybill, which keeps the stage before it too. */
export function isDhlExpressFinalStatus(description: string): boolean {
  return description.replace(/\s+/g, ' ').trim().toLowerCase().replace(/\.?$/, '.') === FINAL_STATUS;
}

/** Whether a checkpoint is DHL's record of another service for the shipment, which keeps the stage before it too. */
export function isDhlExpressServiceChange(description: string): boolean {
  return description.replace(/\s+/g, ' ').trim().toLowerCase().replace(/\.?$/, '.') === SERVICE_CHANGED;
}

/** Whether a checkpoint moves nothing and keeps the stage of the scan before it. */
export function isDhlExpressNotice(description: string): boolean {
  return isDhlExpressPieceDelivery(description) || isDhlExpressClearanceAhead(description) || isDhlExpressFinalStatus(description)
    || isDhlExpressServiceChange(description);
}

type Checkpoint = { description?: string; stage?: string; stage_source?: string; time?: string; local_time?: string };

/**
 * The country a shipment goes to by its clearance notes, which only the destination's facilities write: undefined
 * without a note, or when the notes name several countries or one this knows no code of.
 */
export function clearanceDestination(events: ReadonlyArray<{ description?: string; location?: string }>): string | undefined {
  const [country, ...others] = new Set(events.flatMap(({ description, location }) =>
    isDhlExpressClearanceAhead(description ?? '') ? [facilityCountry(location)] : []));
  return country && !others.length && /^[A-Z]{2}$/.test(country) ? country : undefined;
}

/**
 * Events newest first by their instants, as DHL can list them by each facility's wall clock: a scan abroad then stands
 * among those of hours before or after it, and a note that keeps the stage before it would take the wrong one. Scans of
 * one instant keep DHL's order, and so does the whole history when one has no instant.
 */
export function inTimeOrder<T extends Checkpoint>(events: T[]): T[] {
  if (!events.every((event) => event.time)) return events;
  return [...events].sort((left, right) => Date.parse(right.time!) - Date.parse(left.time!));
}

const minute = (event: Checkpoint) => (event.time ?? event.local_time)?.slice(0, 16);

/**
 * Whether a delivery is that of some pieces only: DHL writes "Delivered" and the piece delivery in one minute for them
 * too, and a courier takes the others out, or moves them, after it.
 */
function deliversPieces(events: readonly Checkpoint[], index: number): boolean {
  const at = minute(events[index]!);
  return events[index]!.stage === 'delivered' && at !== undefined
    && events.some((event) => isDhlExpressPieceDelivery(event.description ?? '') && minute(event) === at)
    && ['out_for_delivery', 'in_transit', 'failed_attempt'].includes(
      events.slice(0, index).reverse().find((event) => !isDhlExpressNotice(event.description ?? ''))?.stage ?? '');
}

/**
 * Events newest first, each delivery of some pieces, clearance note, final status and change of service on the stage of the
 * staged scan before it.
 * Run it after withHolds, so a note takes the stage its hold has in the history.
 */
export function withPieceDeliveries<T extends Checkpoint>(events: T[]): T[] {
  const read = [...events];
  const keeps = events.map((event, index) => isDhlExpressNotice(event.description ?? '') || deliversPieces(events, index));
  for (let index = read.length - 1; index >= 0; index--) {
    if (!keeps[index]) continue;
    const previous = read.find((_, older) => older > index && !keeps[older])?.stage ?? 'registered';
    read[index] = { ...read[index]!, stage: previous, stage_source: 'none' };
  }
  return read;
}

/**
 * Whether DHL's headline, which stays "Delivered", names a delivery of some pieces that `withPieceDeliveries` read as
 * such: the newest scan is then where the shipment stands.
 */
export function isPiecesHeadline(headline: Checkpoint, events: readonly Checkpoint[]): boolean {
  return headline.stage === 'delivered' && !isDhlExpressNotice(headline.description ?? '') && !events.some((event) => event.stage === 'delivered')
    && events.some((event) => event.stage_source === 'none' && event.description === headline.description && minute(event) === minute(headline));
}

/** Whether a checkpoint starts the way back to the shipper, by DHL's code or its wording. */
function startsReturn(event: { description?: string; provider_code?: string }): boolean {
  return event.provider_code === 'RT' || (event.description ?? '').replace(/\s+/g, ' ').trim().toLowerCase() === 'returned to shipper';
}

/**
 * Events newest first, a delivery after the return to the shipper being that return's delivery to the shipper. A
 * shipper can send the parcel again under the same waybill: a delivery in another country than its pickup's is the
 * consignee's, unless DHL names another country as the consignee's (`destination`, its ISO code).
 */
export function withReturnDeliveries<T extends { description?: string; provider_code?: string; stage?: string; stage_source?: string }>(events: T[], destination?: unknown): T[] {
  let returned = false;
  const country = (event: T | undefined) => facilityCountry((event as { location?: unknown } | undefined)?.location);
  const consignee = countryCode(destination);
  const origin = country([...events].reverse().find((event) => event.stage === 'accepted'));
  return [...events].reverse().map((event) => {
    const there = country(event);
    const abroad = origin && there && there !== origin && there === (consignee ?? there);
    if (returned && !abroad && event.stage === 'delivered') return { ...event, stage: 'returned', stage_source: 'carrier_map' };
    if (!startsReturn(event)) return event;
    returned = true;
    return { ...event, return_state: 'under_way' };
  }).reverse();
}

const PAID = 'payment is received and recorded for shipment related fees';
const HELD: ReadonlySet<string | undefined> = new Set(['customs', 'exception', 'failed_attempt']);
const ON_HOLD = 'shipment is on hold';

const checkpointWording = (event: { description?: string }) => (event.description ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Events newest first, a payment of the fees keeping the stage of the scan before it. It ends a hold or a wait in customs,
 * whose clearance completes next, but the recipient can also pay before the parcel leaves or once the courier has it.
 */
export function withPayments<T extends { description?: string; stage?: string }>(events: T[]): T[] {
  const read = [...events];
  for (let index = read.length - 1; index >= 0; index--) {
    if (checkpointWording(read[index]!) !== PAID) continue;
    const before = read.slice(index + 1).find((event) => !isDhlExpressNotice(event.description ?? ''));
    if (before?.stage && !HELD.has(before.stage) && checkpointWording(before) !== ON_HOLD) read[index] = { ...read[index]!, stage: before.stage };
  }
  return read;
}

const CLEARANCE_STEP = 'clearance event';
const WAIT_STEP = 'scheduled to depart on the next planned movement';
// Where DHL has the parcel and moves it on: a hold there waits for the next departure or round.
const WITH_DHL: ReadonlySet<string | undefined> = new Set(['accepted', 'in_transit', 'out_for_delivery', 'failed_attempt']);

/**
 * Events newest first, each hold on the stage its history gives it. DHL writes a hold without its reason. Most are a pause
 * at a facility until the next transport, over within the day. One in the minute of a clearance step, or after it, is that
 * customs hold: DHL repeats the pair each day the parcel waits in clearance. One in the minute of the wait for the next
 * planned movement is that wait. A second hold with nothing moving since the first is a problem, and so is one before DHL
 * has the parcel or once its way there is over.
 */
export function withHolds<T extends { description?: string; stage?: string; stage_source?: string; time?: string | null; local_time?: string }>(events: T[]): T[] {
  const clock = (event: T) => event.time ?? event.local_time ?? '';
  const at = (step: string) => new Set(events.filter((event) => checkpointWording(event) === step && clock(event)).map(clock));
  const [clearance, waiting] = [at(CLEARANCE_STEP), at(WAIT_STEP)];
  const read = [...events];
  let before: string | undefined;
  // The hold the parcel stands on since its last movement. DHL's headline repeats the newest scan, at times without its time.
  let held: { at: string; stage: string } | undefined;
  for (let index = read.length - 1; index >= 0; index--) {
    const event = read[index]!, wording = checkpointWording(event), time = clock(event);
    if (wording !== ON_HOLD) {
      if (isDhlExpressNotice(event.description ?? '')) continue;
      held = undefined;
      if (wording !== PAID) before = event.stage;
      continue;
    }
    const paired = clearance.has(time) ? 'customs' : waiting.has(time) ? 'in_transit' : undefined;
    const repeated = held && (!time || held.at === time) ? held.stage : undefined;
    const stage = paired ?? repeated ?? (before === 'customs' ? 'customs' : !held && WITH_DHL.has(before) ? 'in_transit' : 'exception');
    if (!paired) held = { at: time, stage };
    read[index] = { ...event, stage, stage_source: 'carrier_map' };
  }
  return read;
}

/** The checkpoint's stage from DHL's own wording, if the wording is one of DHL's checkpoints. */
export function dhlExpressCheckpointStage(description: string): Stage | undefined {
  const text = description.toLowerCase();
  return EXACT.get(text) ?? PREFIXES.find(([start]) => text.startsWith(start))?.[1];
}

/** The checkpoint's stage from its wording, else from the unified feed's event code. */
function checkpointStage(description: string, code?: string | null): Stage | undefined {
  return dhlExpressCheckpointStage(description) ?? (code ? CODES.get(code.trim().toUpperCase()) : undefined);
}

export function dhlExpressStage(description: string, code?: string | null): { stage: Stage; source: string } {
  const stage = checkpointStage(description, code);
  return stage ? { stage, source: 'carrier_map' } : classifyWording(description, 'pending');
}

// A checkpoint worded for a reader of another language reads as its English (`dhlExpressWorded`).
const english = (wording: string) => dhlExpressEnglish(wording) ?? wording;

/** What the map says about one scan: its checkpoint wording, else its event code. The web feed has no codes. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (isDhlExpressNotice(english(wording)) ? undefined : checkpointStage(english(wording), code)),
  gaps: [],
  gapNote: (_code, wording) => (isDhlExpressPieceDelivery(english(wording))
    ? 'The delivery of some pieces of a multi-piece shipment, while others are on the way or in the minute the rest is delivered: the shipment keeps the stage it had.'
    : isDhlExpressClearanceAhead(english(wording))
      ? "The note that the destination's clearance may start while the parcel travels, written from the pickup on: the shipment keeps the stage it had."
      : isDhlExpressFinalStatus(english(wording))
        ? "DHL's word that nothing further comes under the waybill, without saying where the parcel is: the shipment keeps the stage it had."
        : isDhlExpressServiceChange(english(wording))
          ? "DHL's record that the shipment travels under another service than the one booked: no movement, so the shipment keeps the stage it had."
          : undefined),
};
