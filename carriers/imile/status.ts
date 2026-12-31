import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierEvent } from '../../core/result/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { respelled } from '../../core/status/spelling.js';
import { statusMap as cainiaoStatusMap } from '../aliexpress/status.js';
import { imileEnglish } from './language.js';
import { withoutContacts } from './wording.js';

/**
 * iMile's `trackStage` codes, by the label the reply gives them. Delivered
 * and returned decide the stage whatever the wording says, but for a delivery
 * back to the sender, which iMile files under Delivered in Brazil.
 */
const DECISIVE: ReadonlyMap<string, Stage> = new Map([
  ['2060', 'delivered'], // Delivered.
  ['2065', 'returned'], // Returned to Client.
]);

/**
 * iMile's hand-over to another carrier for the last mile, "【CDC-SP】 Loading completed.LM vendor:安骏快递": the parcel
 * loaded onto that carrier's truck, which iMile files under Delivered (`2060`) as its own part ends.
 */
const HAND_OVER = /^(?:[^:]{1,120}: )?loading completed[.。]?\s*lm vendor\s*[:：]\s*(\S.*)$/;

/** The carrier iMile hands the parcel to for the last mile, as its hand-over scan names it, or undefined for any other scan. */
export const imileVendor = (wording: string): string | undefined => HAND_OVER.exec(imilePhrase(wording))?.[1];

/**
 * Return Handling Process: the parcel goes back after its delivery failed.
 * Its scans are the way back, centres receiving it and drivers' reasons, so
 * the return is under way until a sentence says the sender has it.
 */
const RETURNING = '1008';

/** The other codes, when the wording is not one of iMile's own sentences. */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['1001', 'registered'], // Order Creation: the sender's order, before iMile has the parcel.
  ['2005', 'accepted'], // Pick Up: collected from the sender.
  // Received at iMile's first centre in the destination country, after any
  // flight and clearance: movement, not a first acceptance.
  ['2004', 'in_transit'],
  ['1002', 'in_transit'], // In Transit: flights, clearance and centres.
]);

/** The code whose scans its wording tells apart: arrivals, delivery runs, attempts and drivers' reasons. */
const DELIVERY = '1003';

/**
 * iMile's own sentences and drivers' reasons, without the centre names in
 * 【】 and the closing full stop, with the stage they mean. Null marks a scan
 * that moves nothing: a driver's reason that does not establish a loss and
 * a stock count.
 */
const PHRASES: ReadonlyMap<string, Stage | null> = new Map<string, Stage | null>([
  ['order submitted, pending to receive', 'registered'],
  ['order submitted', 'registered'],
  ['your order has assigned pickup driver', 'registered'],
  ['your order has been picked up', 'accepted'],
  // The courier's collection from the sender called off, before a driver is assigned again: still with the sender.
  ['the pick-up task has been cancelled', null],
  // A store sending the parcel out, logged without a code before iMile's first centre receives it: whose store, the
  // reply does not say, so the receipt that follows is the acceptance. Some parcels word it "Out of stocks".
  ['out of stores', null],
  ['out of stocks', null],
  // Logged without a code the day after the order, days before iMile's first centre receives the parcel: on its way there.
  ['the shipment is in transit to imile', 'in_transit'],
  ['your order has been received', 'in_transit'],
  // The same with the centre after it, as a line relays iMile's scans in Mexico.
  ['your order has been received at', 'in_transit'],
  ['received', 'in_transit'],
  ['your order has arrived at', 'in_transit'],
  ['arrived in warehouse', 'in_transit'],
  ['arrived', 'in_transit'],
  ['your order has been shipped from', 'in_transit'],
  // A centre sends the parcel on to the next, the delivery station in 【】 after it, as JS Express relays it.
  ['parcel shipped to', 'in_transit'],
  // The same centre sending the parcel on without naming the next, as JS Express relays it.
  ['shipment dispatched', 'in_transit'],
  ['goods put on shelves completed', 'in_transit'],
  ['parcel is currently being processed', 'in_transit'],
  ['the flight has taken off', 'in_transit'],
  ['flight arrived - waiting for customs clearance', 'customs'],
  ['clearance start', 'customs'],
  ['clearance processing', 'customs'],
  ['airplane clearance finish,ready to ship to', 'in_transit'],
  // The clearance done and the parcel on a truck to iMile's warehouse.
  ['clearance finished, shipment already uploaded to the truck, will be send to warehouse as soon', 'in_transit'],
  // The round put off, with no attempt reported.
  ['unforeseen circumstances', 'in_transit'],
  ['force majeure', 'in_transit'],
  // Put off for want of drivers, too.
  ['da lack of capacity', 'in_transit'],
  // The driver's round that ended before it reached the parcel, "Ruta no Completada" and "Giro non ultimato" in its other
  // languages: no door was tried.
  ['route not completed', 'in_transit'],
  ['<route not completed>', 'in_transit'],
  // The driver is named before the parcel leaves the centre.
  ['your order has assigned delivery driver', 'in_transit'],
  ['dispatch task assigned to da', 'in_transit'],
  ['our delivery associate is out for delivery', 'out_for_delivery'],
  ['shipment out for delivery', 'out_for_delivery'],
  ['delivery attempt finished,return to local logistics company warehouse', 'failed_attempt'],
  ['delivery attempt failure,return to local logistics company warehouse', 'failed_attempt'],
  // The same return to the delivery station, as relayed to WanbExpress's tracker and as results show it.
  ['back to ds', 'failed_attempt'],
  ['back at the delivery station', 'failed_attempt'],
  // Drivers' reasons, each followed by the attempt's end and the return to the centre.
  ['switch off', 'failed_attempt'],
  // The number the recipient left reaches no one, after the round out for delivery.
  ['wrong phone number', 'failed_attempt'],
  ['invalid number', 'failed_attempt'],
  ['uncontactable-no answer/switched off', 'failed_attempt'],
  ['<uncontactable-no answer/switched off>', 'failed_attempt'],
  // The delivery station found the parcel damaged when it came in; the misspelling is iMile's.
  ['damaged already when recieve', 'exception'],
  // The driver could not reach the recipient, after the round out for delivery.
  ['failed attempt to contact', 'failed_attempt'],
  ['client cannot be contacted', 'failed_attempt'],
  ['customer wants to change location', 'failed_attempt'],
  // On the delivery run only (`1003`); on the way to the delivery office (`1002`) it is a delay.
  ['traffic, strike, bad weather', 'failed_attempt'],
  ['user not at home', 'failed_attempt'],
  ['consignee not at home', 'failed_attempt'],
  // The business was closed when the round reached it.
  ['the company/store is closed', 'failed_attempt'],
  // Nobody collected the parcel from its pickup point, and the driver took it back.
  ["your parcel's self-pickup failed. the driver has retrieved the parcel", 'failed_attempt'],
  ['wrong address', 'failed_attempt'],
  // The same reason with iMile's detail in brackets, after the round out for delivery.
  ['wrong address(insufficient address details)', 'failed_attempt'],
  // Its wrong-address reasons, which it heads with "WA-": the postal code, the street or the house number is wrong.
  ['incorrect postal code', 'failed_attempt'],
  ['incorrect street name', 'failed_attempt'],
  ['incorrect house number', 'failed_attempt'],
  ['<bad address>', 'failed_attempt'],
  // The recipient refused the parcel at the door.
  ['refuse to accept', 'failed_attempt'],
  ['rejected by consignee', 'failed_attempt'],
  // A recipient iMile cannot reach, on the delivery run before the return starts.
  ['need to return', 'exception'],
  ['lost order', null],
  // After a failed attempt the recipient chose to collect the parcel; the drop-off at a pickup point follows.
  ['the delivery method has been confirmed with the recipient as self-pickup', null],
  ['inventory count scan', null],
  // A delivery booked again, without its day, between a round out for delivery and the attempt's end or the next round.
  ['scheduled delivery', null],
  // The delivery time changed during a round out for delivery, without a day or a reason.
  ['change of delivery time', null],
  ['your order has been delivered successfully', 'delivered'],
  // The short form of a centre's delivery, "【centre】Delivered", as JS Express relays it, and the German centres' form
  // naming who took the parcel: "【centre】Delivered, receiver type:【Self or Family】.".
  ['delivered', 'delivered'],
  ['your package was received', 'delivered'],
  // A closing sentence for the delivery (`2067`), written weeks after a city distribution centre took the parcel in,
  // with no round before it: the delivery done.
  ['parcel already finished delivery', 'delivered'],
  ['order delivery failed, returning to sender', 'exception'],
  // The third failed attempt (`2084`), at the minute the return starts.
  ['we failed to deliver your order', 'failed_attempt'],
  // The delivery order closed without a delivery, as the return starts (`1008`), also as Shouwu relays it.
  ['order closed', 'exception'],
  // The returning parcel given up at a return centre: neither its recipient nor its sender gets it.
  ['return parcel already been abandoned', 'exception'],
  ['shipment returned to origin', 'returned'],
  ['return signature', 'returned'],
  ['package was returned to the sender', 'returned'],
]);

/** The delivery day booked at the local warehouse, a date after the opening. */
const SCHEDULED = /^(?:shipment is )?scheduled to\b/;
const RETURN_START = /^start returning\s*[,，]\s*reason\s*:/;

/**
 * Sentences that carry a date or a reason after a fixed opening. A booked
 * flight and a scheduled delivery day are no movement.
 */
const OPENINGS: readonly (readonly [RegExp, Stage | null])[] = [
  // The origin airport's warehouse took the parcel in; the flight it books follows.
  [/^origin port warehouse receive\b/, 'in_transit'],
  // The centre named without 【】, as a line relays iMile's German centres: "Your order has been shipped from iMile Example DC Center.".
  [/^your order has been shipped from [\p{L}\d][\p{L}\d .-]{1,60}$/u, 'in_transit'],
  // A centre's or delivery station's arrival named without 【】 too, as the Brazilian centres write it, under the transit
  // or the delivery code: "Your order has arrived at DS Sample dispatch facility.". statuses.json writes the name as "…".
  [/^your order has arrived at [\p{L}\d][\p{L}\d .…-]{1,60}$/u, 'in_transit'],
  [HAND_OVER, 'in_transit'],
  [/^flight schedule etd\b/, null],
  [SCHEDULED, null],
  // The driver named before the parcel leaves the station, with their name and phone in brackets, as in Peru:
  // "Dispatch assigned to DA (DA：<name>, Tel：<phone>)".
  [/^dispatch assigned to da\b/, 'in_transit'],
  [/^the driver failed to deliver\b/, 'failed_attempt'],
  // The return starting, with iMile's reason in brackets: "Start returning，reason:[Three delivery attempts failed]".
  [RETURN_START, 'exception'],
  // The driver could not book the delivery with the recipient, with the reason: "failed to schedule due to [noanswer]".
  [/^failed to schedule due to\b/, 'failed_attempt'],
  // The parcel waits at a pickup point the sentence names, for the recipient's code. The page writes
  // the point and its address in 【】, which the phrase leaves out; a stored wording keeps them, and one that names
  // neither keeps its second sentence alone.
  [/^(?:the parcel has been delivered to\b.*\. )?please collect your parcel\b.* using your pickup code$/, 'ready_for_pickup'],
];

// iMile's support footer or hotline after the sentence, which the adapter drops and a stored wording may keep: "If you
// have any questions, …" after a Brazilian delivery or a return, "Customer service hotline: …" or "(iMile Customer
// Service, Tel: … Business hours: …)" after a round out for delivery.
export const IMILE_SUPPORT = /\s*(?:If you have any questions?|Customer service hotline|\(\s*iMile Customer Service)\b[\s\S]*$/i;

// Who took a delivered parcel or where it was left, after the sentence: ", Receiver Type: Mail box".
export const RECEIVER_TYPE = /\s*[,，;；]?\s*\breceiver type\b[^.。]*/i;

/**
 * A wording as the phrases list it: lower case, without the 【】 names, the receiver type a
 * delivery names, the driver's phone or the heading of a wrong-address reason, single spaces, no closing full stop.
 */
export function imilePhrase(wording: string): string {
  return respelled(withoutContacts(wording)).replace(/【[^】]*】/g, ' ').replace(RECEIVER_TYPE, '').replace(IMILE_SUPPORT, '').toLocaleLowerCase('en-US')
    .replace(/\s+/g, ' ').trim().replace(/\s*\.$/, '').replace(/^wa-(?=incorrect )/, '');
}

/** Drivers' reasons iMile also gives a parcel held up before its delivery run. */
const DELAYS: ReadonlySet<string> = new Set(['traffic, strike, bad weather']);

// The name a stored wording shows before the sentence ("BOG: Clearance start."), which iMile writes in 【】.
const HEADING = /^[^:]{1,120}: (?=\S)/;

/**
 * What iMile's own sentences say: a stage, null for a scan that moves nothing, undefined for a sentence they do not know.
 * A sentence the adapter worded for a reader of another language says what its English says.
 */
function phraseStage(code: string, worded: string): Stage | null | undefined {
  const wording = imileEnglish(worded) ?? worded;
  const read = (phrase: string) => {
    if (DELAYS.has(phrase) && code !== DELIVERY) return 'in_transit';
    if (PHRASES.has(phrase)) return PHRASES.get(phrase)!;
    return OPENINGS.find(([opening]) => opening.test(phrase))?.[1];
  };
  const phrase = imilePhrase(wording);
  const stage = read(phrase);
  const heading = stage === undefined ? HEADING.exec(phrase) : null;
  return heading ? read(phrase.slice(heading[0].length)) : stage;
}

/**
 * The stage one of iMile's sentences gives its scan under iMile's code for it, null for a scan
 * that moves nothing, undefined for a sentence iMile's map does not know.
 */
export const imileSentenceStage = (code: string, wording: string): Stage | null | undefined => phraseStage(code, wording);

/**
 * Sentences iMile writes only under its return code (`1008`), read so when a relay drops the code: a centre receiving
 * the returning parcel, "【Maglod RDC】Shipment received.", and its return centre handing it back, "【Example RC】Shipment
 * returned.", as it closes the order: the return is under way until iMile says it reached the sender. Its receipts on the
 * way to the recipient say "Your order has been received." or "Received.".
 */
const RELAYED_RETURN: ReadonlyMap<string, Stage> = new Map([['shipment received', 'exception'], ['shipment returned', 'exception']]);
const CENTRE_FIRST = /^\s*【[^】]+】/;

/** Whether a relayed scan is one of those sentences, its centre in 【】 before it: the parcel goes back to its sender. */
export const imileRelayedReturn = (wording: string): boolean => CENTRE_FIRST.test(wording) && RELAYED_RETURN.has(imilePhrase(wording));

/** Whether a relayed scan closes the delivery order without a delivery, as iMile does beside its return. */
export const imileOrderClosed = (wording: string): boolean => CENTRE_FIRST.test(wording) && imilePhrase(wording) === 'order closed';

/**
 * The stage one of iMile's sentences gives its scan as another tracker relays it, without a code:
 * opening with the centre's name in 【】, as iMile writes it. Undefined for any other wording and for
 * a scan that moves nothing.
 */
export function imileRelayedStage(wording: string): Stage | undefined {
  if (!CENTRE_FIRST.test(wording)) return undefined;
  const stage = phraseStage('', wording);
  return stage === undefined ? RELAYED_RETURN.get(imilePhrase(wording)) : stage ?? undefined;
}

/**
 * iMile's step labels, with the codes iMile's own tracker gives them. Lines relay iMile's scans, in Germany
 * or Italy for instance, as the label, a comma and iMile's sentence: "Delivery, Our delivery associate is out
 * for delivery.", "In Transit, Your order has been shipped from 【…】.". Some rows have no space after the comma.
 */
const STEP_LABELS: ReadonlyMap<string, string> = new Map([
  ['order creation', '1001'], ['pick up', '2005'], ['received', '2004'],
  ['in transit', '1002'], ['delivery', DELIVERY], ['delivered', '2060'], ['return handling process', RETURNING],
]);
const LABELLED = /^([a-z ]{5,24}), ?(?=\S)/i;

/**
 * The stage iMile's sentence gives a scan a line relays after iMile's step label, under the label's code:
 * null for one that moves nothing, undefined for any other wording, such as USPS's under a label of its own.
 */
export function imileLabelledStage(wording: string): Stage | null | undefined {
  const step = LABELLED.exec(wording.trim());
  const code = step && STEP_LABELS.get(step[1]!.toLocaleLowerCase('en-US'));
  if (!code) return undefined;
  const sentence = wording.trim().slice(step[0].length);
  // On the way back the code decides, as iMile's map reads it: a centre's receipt or a hub's hand-on is the return under way.
  return code === RETURNING ? imileMappedStage(code, sentence) : phraseStage(code, sentence);
}

/**
 * Whether a scan starts the way back to the sender: Return Handling Process (`1008`), or the
 * sentence that starts the return with its reason, which follows a third failed attempt.
 */
export function imileReturnStart(code: string, wording: string): boolean {
  if (code === RETURNING) return true;
  const phrase = imilePhrase(wording);
  return RETURN_START.test(phrase.slice(HEADING.exec(phrase)?.[0].length ?? 0));
}

/** Whether a scan puts the round off with no attempt at the door: its reason, without the brackets some lines keep. */
export const imilePutOff = (wording: string): boolean => PUT_OFF.test(wording.trim());
const PUT_OFF = /^<?(?:route not completed|unforeseen circumstances|force majeure|da lack of capacity)>?\.?$/i;

// iMile's parcel back at its delivery station after a run, "【Erkelenz01】 Back To DS.", as lines relay it and results
// put it in words.
const BACK_TO_STATION = /\bback (?:to ds|at the delivery station)\.?$/i;

/**
 * The parcel back at the station ends the run before it, in a history newest first: after the
 * driver's failed attempt it is that attempt told again, a notice; after a run that never reached
 * the parcel ("<Route not completed>", in transit) it is no attempt either. Alone after the round,
 * it is the failed attempt. Lines that relay iMile's scans without its codes read them so.
 */
export function readImileStationReturns(events: readonly CarrierEvent[]): void {
  let previous: CarrierEvent | undefined;
  for (const event of [...events].reverse()) {
    if (event.stage === 'failed_attempt' && BACK_TO_STATION.test(event.description ?? '')) {
      if (previous?.stage === 'failed_attempt') event.stage_source = 'none';
      else if (previous?.stage === 'in_transit') event.stage = 'in_transit';
    }
    if (event.stage) previous = event;
  }
}

/** The stage iMile's code and sentences give a scan, null for one that moves nothing, undefined when neither decides. */
export function imileMappedStage(code: string, wording: string): Stage | null | undefined {
  const phrase = phraseStage(code, wording);
  if (phrase === null) return null;
  if (phrase === 'returned') return phrase;
  if (code === RETURNING) return 'exception';
  // Delivered (`2060`) closes iMile's part here: the last mile's carrier still has the parcel to deliver.
  if (imileVendor(wording)) return phrase;
  return DECISIVE.get(code) ?? phrase ?? CODES.get(code);
}

/**
 * A scan's stage: iMile's code and sentences, else the shared wording rules.
 * A delivery-stage scan they do not read stays in transit as the fallback.
 */
export function imileStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = imileMappedStage(code, wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (mapped === null) return null;
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' && code !== DELIVERY ? null : worded;
}

/** iMile's own codes are numbers; Cainiao's action codes, on the scans of its leg, are words. */
const IMILE_CODE = /^\d{1,6}$/;

/** iMile's map for its own scans, and Cainiao's for the scans of Cainiao's leg in front of them. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code && !IMILE_CODE.test(code)
    ? cainiaoStatusMap.stage(code, wording)
    : imileMappedStage(code ?? '', wording) ?? (code ? undefined : imileRelayedStage(wording))),
  gaps: [
    { wording: 'the pick-up task has been cancelled.', note: 'The courier\'s collection from the sender called off, before a pickup driver is assigned again: the parcel is still with the sender, so it keeps the stage of the scan before it.' },
    { wording: 'out of stores', note: 'A store sending the parcel out, logged without a code before iMile\'s first centre receives it; the reply does not say the store is iMile\'s, so the parcel keeps the stage of the scan before it, its order record\'s, and the receipt that follows is its acceptance.' },
    { wording: 'out of stocks', note: 'The same store dispatch as "Out of stores", worded otherwise: logged without a code before iMile\'s first centre receives the parcel, so the parcel keeps the stage of the scan before it, its order record\'s, and the receipt that follows is its acceptance.' },
    { code: DELIVERY, wording: 'lost order', note: 'A driver\'s reason during a delivery run, followed by the attempt\'s end; the parcel it was seen on went out again and was delivered, so it does not establish a loss.' },
    { code: DELIVERY, wording: 'the delivery method has been confirmed with the recipient as self-pickup.', note: 'The recipient chose to collect the parcel after a failed attempt; it keeps the stage of the scan before it until the pickup point has the parcel.' },
    { code: DELIVERY, wording: 'scheduled delivery', note: 'A delivery booked again, without its day, between a round out for delivery and the attempt\'s end or the next round: it moves nothing, so it keeps the stage of the scan before it.' },
    { code: DELIVERY, wording: 'change of delivery time', note: 'The delivery time changed during a round out for delivery, without a day or a reason: it moves nothing, so it keeps the stage of the scan before it.' },
    ...cainiaoStatusMap.gaps,
  ],
  gapNote: (code, worded) => {
    const wording = imileEnglish(worded) ?? worded;
    // Booked as the parcel reaches the delivery country, under the transit code, or after a failed attempt.
    if (['1002', DELIVERY].includes(code ?? DELIVERY) && SCHEDULED.test(normalizeStatusWording(wording))) {
      return 'A delivery day booked, as the parcel reaches the delivery country or after a failed attempt for the new round: the adapter reads it as the expected delivery, and the parcel keeps the stage it had.';
    }
    // The station's name in 【】 and the flight's airports and clocks vary.
    const phrase = imilePhrase(wording);
    if (phrase === 'inventory count scan') {
      return 'A stock count at the delivery station, repeated while the parcel waits: it moves nothing, so the parcel keeps the stage it had.';
    }
    return /^flight schedule etd\b/.test(phrase)
      ? 'A flight booked for the parcel, logged before it leaves with its planned clocks: still to come, so the adapter leaves the row out.'
      : undefined;
  },
  // iMile's sentences are read whole, their centre names in 【】 aside, so a provider relaying them without a code is read
  // as iMile's own scans are.
  wholeWording: true,
};
