import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { statusWordings } from '../../core/status/english.js';
import { HANDOVER_WORDS } from '../../core/status/handover.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import type { CarrierEvent } from '../../core/result/index.js';
import { classifyCttExpressStatus } from '../ctt-express/status.js';
import dhl from '../dhl/statuses.json' with { type: 'json' };
import { imileLabelledStage, imilePutOff } from '../imile/status.js';
import { IMILE_AT_STATION, imileSentenceDepot } from '../imile/wording.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);
// DHL's sentences as DHL's own list stages them, without its announcement and its acceptance: TopYou relays those after
// the flight, when the parcel has long been on its way.
const DHL_WORDINGS = statusWordings(dhl.entries.flatMap(({ wording, stage }) => (
  wording && stage && stage !== 'registered' && stage !== 'accepted' ? [{ wording, stage }] : [])));

/**
 * TopYou's scan status codes, as its tracker labels them. 15 also marks the
 * delivery carrier's scans up to the delivery, out for delivery included, so
 * it says no more than that the parcel moves.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['0', 'registered'], // 预上网: announced, not yet received.
  ['5', 'accepted'], // 头程入库: booked in at the first-mile warehouse.
  ['10', 'in_transit'], // 头程出库: out of the first-mile warehouse.
  ['13', 'in_transit'], // 转运: transferred.
  ['15', 'in_transit'], // 运输途中: in transit.
  ['20', 'in_transit'], // 到达目的国家: arrived in the destination country.
  ['25', 'customs'], // 清关: in customs clearance.
  ['30', 'delivered'], // 已签收: signed for.
  ['35', 'exception'], // 投递异常: a delivery problem.
  ['40', 'returned'], // 退件: returned.
]);
// Codes that settle a scan whatever its wording says.
const DECISIVE = new Set(['30', '40']);

/**
 * The stage iMile's sentences give a scan TopYou relays from iMile, in Germany for instance, after iMile's
 * step label: "Delivery, Our delivery associate is out for delivery.". Null for one that moves nothing,
 * undefined for any other scan, such as USPS's under a label of its own.
 */
const imileRelayStage = imileLabelledStage;

// A pickup point's notice that the parcel waits there for its pickup code: "Arrived, The parcel
// has been delivered to 【…】. Please collect your parcel promptly at 【…】 using your pickup code."
// The tracker leaves the point's name out or fills it in; without one, a result keeps the second sentence alone.
const AT_PICKUP_POINT = /^arrived, (?:the parcel has been delivered to 【[^】]*】\. )?please collect your parcel\b/i;
// PostNord's shop that keeps the parcel, by its name, as HuaHan relays it too; its terminals and the country open with "the".
const AT_SHOP = /^the parcel has arrived at (?!(?:the|a|an|our|your)\b)\S.{0,80}\.$/i;

// The delivery carrier's number, which the tracker appends to the first-mile
// warehouse's outbound scan on a line a post delivers: "…, Lastmile Number:LM…CN".
const LASTMILE = /\s*,\s*lastmile number\s*:\s*([a-z0-9]+)$/i;

/** A scan's wording without the delivery carrier's number after it, which the result gives as the hand-off. */
export const withoutLastmile = (wording: string): string => wording.replace(LASTMILE, '');

/** The delivery carrier's number a scan's wording ends with, in capitals, or undefined. */
export const lastmileNumber = (wording: string): string | undefined => LASTMILE.exec(wording)?.[1]?.toUpperCase();

// TopYou's words for its hand-over to the delivery carrier, whose round can come days later.
const HANDED_OVER = /^shipment is out for delivery\.?$/i;
// TopYou's words for a round of the delivery carrier that ended before it reached the parcel, at the second of iMile's
// "Route not completed": iMile brings the parcel on a later round, and nothing is destroyed.
const ROUND_UNFINISHED = /^shipment is undeliverable and will be destroyed\.?$/i;
const UNFINISHED_WORDS = 'Delivery round not completed';

/** A scan's wording as shown: TopYou's hand-over, which it words as the delivery round, and its unfinished round say what they are. */
export const shownWording = (wording: string): string => (HANDED_OVER.test(wording.trim()) ? HANDOVER_WORDS
  : ROUND_UNFINISHED.test(wording.trim()) ? UNFINISHED_WORDS : wording);

const DELIVERED = /^shipment delivered to customer\.?$/i;
const TIMER_MS = 3_600_000;

/**
 * TopYou's hand-over to the delivery carrier and its delivery where a timer wrote both, on lines into Germany: next to
 * each other with no scan of that carrier between them, the delivery an hour after the hand-over to the second. The
 * hand-over itself comes as long after the clearance on one parcel as on the next. A delivery TopYou takes from the
 * carrier's scans stands at the second of the carrier's.
 */
export function timedDelivery<T extends CarrierEvent>(events: readonly T[]): T[] {
  const at = (event: T) => Date.parse(event.time ?? '');
  const sorted = [...events].sort((a, b) => at(b) - at(a));
  const worded = (event: T | undefined, pattern: RegExp) => pattern.test((event?.original_description ?? event?.description ?? '').trim());
  const index = sorted.findIndex((event, position) => worded(event, DELIVERED) && worded(sorted[position + 1], HANDED_OVER)
    && at(event) - at(sorted[position + 1]!) === TIMER_MS);
  return index < 0 ? [] : [sorted[index]!, sorted[index + 1]!];
}

// iMile's reason for a round without a delivery, and the attempt's end after it, as TopYou relays them.
const IMILE_STEP = /^delivery, /i;
const ATTEMPT_END = /^delivery, delivery attempt (?:finished|failure)\b/i;

/** Whether a scan is the end of iMile's attempt, under iMile's step label. */
export const isAttemptEnd = (wording: string): boolean => ATTEMPT_END.test(wording.trim());

/**
 * Reads the end of an attempt iMile tells after its reason, a history newest first, as iMile's own results do: the
 * same attempt told again, a notice, or, after a round that never reached the parcel, the parcel back at the station.
 */
export function readAttemptEnds(events: readonly CarrierEvent[]): void {
  let reason: CarrierEvent | undefined;
  for (const event of [...events].reverse()) {
    const wording = event.description ?? '';
    if (event.stage === 'failed_attempt' && isAttemptEnd(wording)) {
      if (reason?.stage === 'failed_attempt') event.stage_source = 'none';
      else if (reason && imilePutOff(reason.description!.replace(IMILE_STEP, ''))) {
        event.stage = 'in_transit';
        event.original_description = wording;
        event.description = IMILE_AT_STATION;
      }
    }
    if (event.stage && isImileRelay(wording)) reason = event;
  }
}

/** Whether TopYou relays the scan from iMile: iMile's step label and a sentence iMile's map knows. */
export const isImileRelay = (wording: string): boolean => imileRelayStage(wording) !== undefined;

/** The depot a scan relayed from iMile names after iMile's step label: "Delivery, Your order has arrived at Exampletown01". */
export const imileRelayDepot = (wording: string): string => (isImileRelay(wording)
  ? imileSentenceDepot(wording.replace(/^[a-z][a-z ]{2,30}, /i, '')) : '');

// GOFO's scans TopYou relays in English, in France, Italy and the Netherlands: its regional depot,
// sorting centre, local depot, delivery round and delivery ("Delivered by Hand to Recipient."). TopYou's own first-mile sorting scans name the first mile.
const GOFO_RELAY = new RegExp(`^(?:${[
  'arrived at gofo\\b.*', 'arrived at sorting center', '(?:the package left|package departed from|departed from the) sorting center',
  '(?:arrived at|departed from) the local depot', 'arrived in your region', 'preparing for delivery', 'the driver is out for delivery',
  'courier is out for delivery', 'delivery failed, type: .*', 'your package has been back to the sorting center, type: .*',
  'delivered by .*',
].join('|')})$`, 'i');

/** Whether TopYou relays the scan from GOFO, by GOFO's English wording. */
export const isGofoRelay = (wording: string): boolean => GOFO_RELAY.test(wording.trim());

// CTT Express's labels in Spain and the codes it gives them. TopYou relays a label with CTT's sentence after a comma,
// "En devolución, Tu envío está en camino a la dirección del remitente", or alone.
const CTT_CODES: ReadonlyMap<string, string> = new Map([
  ['enviado', '1000'], ['en reparto', '1500'], ['incidencia en el reparto', '1600'], ['almacenado temporalmente', '1700'],
  ['disponible en punto collectt express', '2310'], ['nuevo reparto', '2400'], ['en devolución', '2500'],
  ['devuelto a remitente', '2700'], ['recogerán en delegación', '2900'],
]);
const CTT_RETURN = '2500';
const CTT_SCAN = /^([^,:.]+)(?:[,:] (.+))?\.?$/;

/** The code and stage CTT Express's label gives a scan TopYou relays from it, or undefined for any other scan. */
function cttScan(wording: string): { code: string; stage: Stage } | undefined {
  const [, label, sentence = ''] = CTT_SCAN.exec(normalizeStatusWording(wording)) ?? [];
  const code = label && CTT_CODES.get(label);
  const stage = code && classifyCttExpressStatus(code, '', `${label}: ${sentence}`)?.stage;
  return code && stage ? { code, stage } : undefined;
}

/** Whether a scan is CTT Express sending the parcel back: its later scans are the way back to the sender. */
export const startsCttReturn = (wording: string): boolean => cttScan(wording)?.code === CTT_RETURN;

// Other delivery carriers' scans TopYou relays: DHL's sentences in English or German, La Poste's in French,
// CTT Express's delivery in Spanish, Cainiao's label and sentence in Spain, Landmark Global's in Belgium, PostNL's and PostNord's in English and a
// pickup point's notice. TopYou's own say "Shipment …", without an article. DHL's headlines on the way to a shop name no
// shipment: "Delivery not possible. Forwarding in postal retail outlet", "Ready for pickup next business day". Nor do its
// sentences about the recipient, a surcharge, an address error or the customs process, and its summary "Lagerfrist überschritten".
const CARRIER_RELAY = new RegExp(`^(?:${[
  '(?:the|your|the international) shipment\\b.*', 'the (?:item|parcel|recipient)\\b.*', 'delivery not possible\\b.*',
  '(?:ready|available) for pickup (?:next business day|shortly)\\.?', 'arrived and ready for pickup soon\\.?',
  'unfortunately delivery of the shipment\\b.*', 'consignment received at the postnl acceptance centre', 'item is nested to commercial bag',
  'shipment ready for collection from packstation\\.?', 'a preferred location was designated\\b.*',
  '(?:die|ihre) sendung\\b.*', 'die auslandssendung\\b.*', 'der (?:empfänger|zollabfertigungsprozess)\\b.*',
  'leider war eine zustellung der sendung\\b.*', 'due to an? (?:surcharge|address error), the shipment\\b.*', 'lagerfrist überschritten\\.?',
  '(?:abholung aus|pickup from) packstation\\b.*', 'the customs clearance process for import\\b.*', 'this shipment will be handed over the local customs office\\b.*', '(?:votre|vos) (?:envoi|colis)\\b.*', 'entregado, (?:tu|el) envío\\b.*',
  '[a-z][a-z ]{2,40}, your shipment\\b.*',
  'grouped at landmark facility', 'outgoing scan at facility', 'in transit', 'out for delivery \\(on the way\\)',
].join('|')})$`, 'i');
// The delivery carrier's delivery, with an empty place before the full stop.
const RELAYED_DELIVERY = /^delivered \.$/i;

/** Whether TopYou relays the scan from the carrier that delivers, whose wall clock is UTC whatever offset it states. */
export const isRelayed = (wording: string): boolean => isImileRelay(wording) || isGofoRelay(wording)
  || cttScan(wording) !== undefined || CARRIER_RELAY.test(wording.trim()) || AT_PICKUP_POINT.test(wording.trim()) || isRelayedDelivery(wording);

/** Whether the scan is the delivery carrier's delivery, on a UTC wall clock with or without an offset. */
export const isRelayedDelivery = (wording: string): boolean => RELAYED_DELIVERY.test(wording.trim());

/** The stage DHL's own list gives a sentence TopYou relays from it word for word, or undefined for any other scan. */
const dhlStage = (wording: string): Stage | undefined => (CARRIER_RELAY.test(wording.trim())
  ? DHL_WORDINGS.stage(normalizeStatusWording(wording)) : undefined);

/**
 * A scan's stage: its wording in TopYou's map, then CTT Express's label, then a delivered or returned
 * code, then DHL's list or iMile's map for a scan relayed from either, then the shared
 * wording rules, then its code. Null for a scan without a stage, or one of
 * iMile's that moves nothing.
 */
export function topyouStage(code: string, wording: string): ClassifiedWording | null {
  const decided = WORDINGS.stage(normalizeStatusWording(wording.replace(LASTMILE, '')))
    ?? (AT_PICKUP_POINT.test(wording.trim()) || AT_SHOP.test(wording.trim()) ? 'ready_for_pickup' : undefined)
    ?? cttScan(wording)?.stage
    ?? (DECISIVE.has(code) ? CODES.get(code) : undefined)
    ?? dhlStage(wording);
  const relayed = decided ? undefined : imileRelayStage(wording);
  if (relayed === null) return null;
  const mapped = decided ?? relayed;
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  if (worded.source !== 'none') return worded;
  const coded = CODES.get(code);
  return coded ? { stage: coded, source: 'carrier_map' } : null;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => topyouStage(code ?? '', wording)?.stage,
  gaps: [],
  gapNote: (_code, wording) => (imileRelayStage(wording) === null
    ? 'A line iMile relays that moves nothing, such as a stock count: the parcel keeps the stage it had.' : undefined),
};
