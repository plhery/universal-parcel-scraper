import type { Stage } from '../../generated/catalog.js';
import { chineseFinalStage, trackingLanguageStage } from '../../core/status/language.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { isJsExpressGap, isJsExpressSeaNote, jsExpressMappedStage } from '../../carriers/js-express/status.js';
import { YTO_MOVING_ON } from '../../carriers/yto/status.js';

// Official v2 status vocabulary, plus TransportArrived/Departed observed in
// public China Post histories, and LocalPickedUp, the destination's last mile
// receiving the parcel after the carrier handed it over (BFE's "El paquete ha
// sido recibido." in Argentina). Expired describes tracking age, not a scan.
export const SUB_STAGES: Record<string, Stage> = {
  InfoReceived: 'registered',
  InTransit_PickedUp: 'accepted', InTransit_Other: 'in_transit', InTransit_LocalPickedUp: 'in_transit',
  InTransit_Departure: 'in_transit', InTransit_Arrival: 'in_transit',
  InTransit_TransportArrived: 'in_transit', InTransit_TransportDeparted: 'in_transit',
  InTransit_CustomsProcessing: 'customs', InTransit_CustomsReleased: 'in_transit',
  InTransit_CustomsRequiringInformation: 'customs',
  AvailableForPickup_Other: 'ready_for_pickup', OutForDelivery_Other: 'out_for_delivery',
  DeliveryFailure_Other: 'failed_attempt', DeliveryFailure_NoBody: 'failed_attempt',
  DeliveryFailure_Security: 'failed_attempt', DeliveryFailure_Rejected: 'failed_attempt',
  DeliveryFailure_InvalidAddress: 'failed_attempt', Delivered_Other: 'delivered',
  Exception_Other: 'exception', Exception_Returning: 'exception', Exception_Returned: 'returned',
  Exception_NoBody: 'exception', Exception_Security: 'exception', Exception_Damage: 'exception',
  Exception_Rejected: 'exception', Exception_Lost: 'exception',
  Exception_Delayed: 'in_transit',
  Exception_Destroyed: 'exception', Exception_Cancel: 'exception',
};

// Correios Brazil's posting and its export unit abroad receiving the item, which 17TRACK files as information received.
const SCANNED = /^objeto (?:postado|recebido na unidade de exporta(?:ção|cao) no pa(?:í|i)s de origem)\.?$/i;
// A shipping partner collecting and moving a USPS item before USPS has it, which 17TRACK files the same way.
const PARTNER_SCANNED = /^(?:(?:arrived|departed) shipping partner facility|picked up by shipping partner)\b/i;
// The arrival at a facility in the partner feed WhatsShip relays for some orders, which 17TRACK files the same way.
const FACILITY_SCANNED = /^shipment arrived at facility\.?$/i;
// A customs step, which 17TRACK can file under the delivery round, as China Post's "Import allowed by destination
// customs" a minute after the round started.
const CUSTOMS = /\bcustoms\b|海关/i;
// A leg between offices, which 17TRACK can file under the delivery round, as Poczta Polska's "In transport" and its
// "Arrival at inward office of exchange" on a parcel's way back to the sender, or a forwarder's "Send it to the next
// stop", which 17TRACK files under transit at the other legs of the same parcel, USPS's legs between its facilities
// as JS Express relays them, and Qiaojie International Logistics's "Parcel received by Transit Facility." and its kin
// from the US hub on. So is TipTop's hand-over to the destination's post, "Delivered to the local post office for
// delivery", and that post's hub and depot before its round, which 17TRACK files under the round: weeks of the last
// mile's own scans follow them. So are the office of exchange sending an item on inside the country, as Swiss Post words
// it, and in Hebrew Israel Post's release from customs, passed on for further handling, and its postmen's department
// passing the item on to the post office that will hand it over.
const LINE_HAUL = new RegExp(['^in transport\\.?$', '\\boffice of exchange\\b', '^send it to the next stop\\.?$', '^in transit to next facility\\.?$',
  '^(?:arrived at|departed) usps (?:regional )?(?:origin |destination )?facility\\.?$',
  '^parcel (?:received by|departed from) (?:transit |destination )?facility\\.?$',
  '^delivered to the local post office for delivery\\.?$', "^we['’]re processing your parcel at our hub\\.?$",
  "^your parcel is at the delivery depot and we['’]ll let you know when it['’]s out for delivery\\.?$",
  '^item has left oe for domestic channels \\(oe\\)$', '^המשלוח שוחרר מפיקוח המכס והועבר להמשך טיפול ?\\.?$',
  ' - יועבר למסירה ביחידת הדואר ?\\.?$'].join('|'), 'i');

// A leg of the journey itself, in words that tell no round, failure, pickup point or delivery: a flight, the arrival in
// the country, a facility at work, import customs released abroad. 17TRACK keeps the main status of the scan before it
// on such rows until a scan sets another one, and it can take that status from a single word: "Airline Handover
// Exception" is filed as a failed delivery, and so are the flight's departure and arrival after it. DHL eCommerce Poland's
// parcel sent on to the point the recipient chose, or kept for the next working day's round, is filed so too. The delivering
// office taking the item in, before its round, is filed as the pickup point, or as the delivery where HuaHan copies USPS's,
// and so is a parcel about to reach the warehouse of the shop that sends it abroad, being checked in there, checked in
// and to be sent on, or on its way there from YTO's branch.
const JOURNEY = new RegExp([
  '^(?:(?:the |your )?(?:package|parcel|shipment|item) is )?in transit\\.?$', '^delay in transit\\.?$',
  '^processing at (?:designated|transit|destination|sort) facility\\.?$',
  '^(?:arrived at|departed from) (?:the )?(?:origin|destination|transit) airport\\.?$', '^arrived? (?:in|at) the destination country\\.?$',
  '^arrived? (?:at )?(?:the )?(?:warehouse|transit ?hub)\\.?$', '^arriving at [^,]{1,40}, and wait for delivery\\.?$',
  '^arriv(?:al|ed) at (?:the )?processing cent(?:er|re)\\.?$', '^境外进口海关放行$', '^your shipment is on its way to dhl servicepoint\\.?$',
  '^shipment ready to be delivered on the next working day\\.?$', '^arrived at (?:post|(?:the )?delivery) office\\.?$',
  '^processing at delivery post office\\.?$', '^receive item at delivery office \\(inb\\)$', '^您的包裹即将到达商家仓库[，,]正在验收中$',
  '^您的包裹已到达【[^【】]{1,100}】[，,]仓库正在验收中(?:[，,。]|$)', '^您的包裹【[^【】]{1,100}】已验收成功[，,]将由(?:集运|中转)仓换单发往目的地(?:[，,。]|$)',
  '^您的包裹已送达【[^【】]{1,100}】[，,]将由中转仓换单发往目的地(?:[，,。]|$)', YTO_MOVING_ON.source].join('|'), 'i');
/** The stages 17TRACK's main status carries over to the legs that follow. */
const CARRIED_OVER: ReadonlySet<Stage> = new Set(['out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'delivered']);
// 17TRACK's copy of a wording after itself: "Delay in transit(中文:Delay in transit)".
const COPY = /\(中文[:：][^()]*\)$/;

/** Whether a scan filed under the code of the round, a failed delivery, the pickup point or the delivery is worded as a leg of the journey. */
export function endCodeOnJourney(code: string, description = ''): boolean {
  const mapped = SUB_STAGES[code];
  return mapped !== undefined && CARRIED_OVER.has(mapped) && JOURNEY.test(description.trim().replace(COPY, '').trim());
}

// The airline or customs holding a parcel up, which 17TRACK files as a failed delivery for the word "exception".
const HANDOVER_EXCEPTION = /^(?:airline handover|flight|airport|customs(?: clearance)?) exception\.?$/i;

/** Whether a scan filed as a failed delivery is worded as a problem before the last mile. */
export function failureCodeBeforeLastMile(code: string, description = ''): boolean {
  return SUB_STAGES[code] === 'failed_attempt' && HANDOVER_EXCEPTION.test(description.trim());
}

/** What the generic transit code hides: a round, a failed delivery, a pickup point or a problem, such as an order cancelled and refunded, its wording names. */
const NAMED_IN_TRANSIT: ReadonlySet<Stage> = new Set(['out_for_delivery', 'failed_attempt', 'ready_for_pickup', 'exception']);

/** Whether a scan under 17TRACK's generic transit takes the stage of its wording, which names the last mile's own step or a problem. */
export function wordedOnGenericTransit(code: string, worded: Stage | undefined): worded is Stage {
  return code === 'InTransit_Other' && worded !== undefined && NAMED_IN_TRANSIT.has(worded);
}

// JD Logistics still to collect the parcel: a courier or a driver assigned, a better one looked for, the sender packing.
const COLLECTION_DUE = /上门取件|下次取件时间|寻找更合适的快递员/;
// DPD's record of the sender's warehouse booking the parcel out, before DPD's first scan of it.
const GOODS_ISSUE = /^goods issue at sender[.!]?$/i;

/** Whether a scan filed as the pickup or under generic transit is worded as a step before the carrier has the parcel. */
export function transitCodeBeforeCollection(code: string, description = ''): boolean {
  return (code === 'InTransit_PickedUp' || code === 'InTransit_Other') && (GOODS_ISSUE.test(description.trim())
    || (COLLECTION_DUE.test(description) && trackingLanguageStage(description) === 'registered'));
}

/** Whether a scan filed under the delivery round's code is worded as a leg between offices. */
export function roundCodeOnLineHaul(code: string, description = ''): boolean {
  return SUB_STAGES[code] === 'out_for_delivery' && LINE_HAUL.test(description.trim());
}

// Israel Post's attempt ("התבצע נסיון מסירה .", a delivery attempt was made) and the notice it leaves, after the
// postmen's department's name ("… - הושארה הודעה והפריט יועבר למסירה ביחידת הדואר": the item goes to the post's unit).
const HEBREW_ATTEMPT = /^(?:התבצע|בוצע) ני?סיון מסירה ?\.?$|(?:^| - )הושארה הודעה(?=[ /]).{0,80}יועבר למסירה ביחידת הדואר ?\.?$/;

// The same in English: Hongkong Post's, filed as the pickup point the item then waits at, and DHL's courier in Poland
// before a closed door.
const ATTEMPT = /^(?:delivery attempted, not delivered|no access to the premises or housing estate closed)\.?$/i;
const ROUND_OR_PICKUP: ReadonlySet<Stage | undefined> = new Set<Stage>(['out_for_delivery', 'ready_for_pickup']);

/**
 * Whether a scan filed under the code of the delivery round or of the pickup point is worded as the attempt that ended
 * the round. Israel Post's missed round in Hebrew comes under the round's code.
 */
export function roundCodeOnFailedAttempt(code: string, description = ''): boolean {
  const wording = description.trim();
  return (ROUND_OR_PICKUP.has(SUB_STAGES[code]) && ATTEMPT.test(wording))
    || (SUB_STAGES[code] === 'out_for_delivery' && HEBREW_ATTEMPT.test(wording));
}

// JD Logistics's parcel at its delivery station, before a courier has it: "您的快件已到达【…站】，电话：…".
const AT_STATION = /^您的(?:生鲜|医药冷链)?快件已(?:到达|抵达)【[^【】]{1,60}(?:站|营业部)】(?:[，,](?:联系)?电话[：:][^，,。]{0,40})?[。.]?$/u;
// The box it travels in, taken in at one of its sorting centers: "<center>分拣中心已收箱，箱号…".
const BOX_TAKEN_IN = /分拣中心已收箱[，,]\s*箱号/u;

/**
 * The stage of a scan in Chinese filed under the delivery round's code whose words end the round or come before it:
 * China Post's attempt that found no full address ("收件人详细地址待确认，待…与收件人再次联系"), and JD Logistics's delivery of
 * fresh goods ("您的生鲜快件已送达，签收后…"), its courier who could not reach the recipient and names another day, the
 * new time agreed with them, and its arrival at a sorting center or at the delivery station.
 */
export function chineseStageUnderRound(code: string, description = ''): Stage | undefined {
  if (SUB_STAGES[code] !== 'out_for_delivery') return undefined;
  const wording = description.trim();
  if (AT_STATION.test(wording) || BOX_TAKEN_IN.test(wording)) return 'in_transit';
  const stage = chineseFinalStage(wording);
  return stage === 'delivered' || stage === 'failed_attempt' || stage === 'in_transit' ? stage : undefined;
}

// The item waiting for its recipient: at Israel Post's unit, which hands it over there and texts the recipient that it
// has arrived ("… - הגיע ליחידה לשם מסירתו לנמען", "… - נשלח מסרון הגעה ליחידה"), or in the locker or store YTO's courier left it in.
const LEFT_FOR_PICKUP = / - (?:הגיע ליחידה לשם מסירתו לנמען|נשלח מסרון הגעה ליחידה) ?\.?$|^drop at locker\/drop at storage\.?$/i;

/** Whether a scan filed under the delivery round's code, or as transit, is worded as the item waiting at a pickup point. */
export function movingCodeAtPickupPoint(code: string, description = ''): boolean {
  return (SUB_STAGES[code] === 'out_for_delivery' || SUB_STAGES[code] === 'in_transit') && LEFT_FOR_PICKUP.test(description.trim());
}

/**
 * Whether a scan filed under the delivery's code is worded as a leg between offices, as HuaHan files its copies of USPS's
 * "Arrived at USPS Facility" before the round.
 */
export function deliveryCodeOnLeg(code: string, description = ''): boolean {
  return SUB_STAGES[code] === 'delivered' && LINE_HAUL.test(description.trim());
}

// A drop at a pickup point, as GLS words it: "The parcel has been delivered at the ParcelShop". A parcel locker is
// left out: USPS's "Delivered, Parcel Locker" is the delivery, to the locker of the recipient's address.
const PICKUP_POINT_DROP = /\bdelivered (?:at|to) (?:the |a )?(?:[\w-]+ )?(?:parcel ?shop|pick ?up point|pudo|service ?point|packstation|relay point|collection point|access point)\b/i;

/**
 * Whether a scan filed under the delivery's code is worded as a drop at a pickup point, where the parcel waits for its
 * recipient, as 17TRACK files GLS's "delivered at the ParcelShop".
 */
export function deliveryCodeAtPickupPoint(code: string, description = ''): boolean {
  return SUB_STAGES[code] === 'delivered' && PICKUP_POINT_DROP.test(description);
}

/**
 * Whether a scan filed under the delivery round's code is one of the notes JS Express writes in Chinese on its sea line to
 * the US, which its feed files under that code from its warehouse on: the container's loading, sailing and arrival at the
 * port, in transit, and the line's forecasts of a sailing or an arrival, which move nothing. JS Express's map reads them.
 */
export function seaNoteOnRoundCode(code: string, description = ''): boolean {
  return SUB_STAGES[code] === 'out_for_delivery' && isJsExpressSeaNote(description);
}

/** Whether such a note is one of the line's forecasts, which keeps the stage the parcel already had. */
export function seaForecastOnRoundCode(code: string, description = ''): boolean {
  return seaNoteOnRoundCode(code, description) && isJsExpressGap(description);
}

/**
 * Whether a scan 17TRACK files under the return's code is worded as a leg in transit: a leg of the return, such
 * as DHL's arrival at a parcel centre on the parcel's way back, which 17TRACK files under the code of the return.
 */
export function returnLeg(code: string, worded: Stage | undefined): boolean {
  return code === 'Exception_Returning' && worded === 'in_transit';
}

/**
 * Codes that yield to any reading of the wording: generic transit, the last mile's receipt, which no specification
 * describes, and a delay, which is a parcel still on its way, as USPS's "We now anticipate delivery … the next
 * business day. We apologize for the delay" reads.
 */
const GENERIC_TRANSIT = new Set(['InTransit_Other', 'InTransit_LocalPickedUp', 'Exception_Delayed']);

/** Whether a scan's sub-status yields to any reading of its wording, a rule scoped to the carrier behind it included. */
export const yieldsToWording = (code: string): boolean => GENERIC_TRANSIT.has(code);

/**
 * The stage a scan's `sub_status` gives it over the stage its wording got
 * (`pending` when no rule read it), or undefined when the code does not
 * outrank the wording. The specific code supplies semantics that Chinese
 * wording cannot provide; the shared delivered, negation and handoff
 * safeguards are kept: generic transit and a delay yield to any reading of the wording,
 * a delivery code to wording that does not read as delivered, and a
 * delivery-round code to wording that reads as delivered or as a customs
 * step or release. Information
 * received yields to a scan of the item that 17TRACK files under it.
 */
export function subStatusStage(code: string, worded: Stage, description = ''): Stage | undefined {
  const mapped = Object.hasOwn(SUB_STAGES, code) ? SUB_STAGES[code] : undefined;
  if (!mapped || (GENERIC_TRANSIT.has(code) && worded !== 'pending')) return undefined;
  if (code === 'InfoReceived' && [SCANNED, PARTNER_SCANNED, FACILITY_SCANNED].some((scan) => scan.test(description.trim()))) return undefined;
  // The parcel sent back waits at a station near its sender ("您的快件已到达[…]，请您及时取件"), which 17TRACK files as
  // returned: until the sender collects it, the return is under way.
  if (mapped === 'returned' && worded === 'ready_for_pickup') return returnLegStage(worded);
  if (mapped === 'out_for_delivery' && worded === 'delivered') return undefined;
  // A round that ended with the parcel kept at a pickup point, as its wording says ("…送达菜鸟驿站暂存").
  if (mapped === 'out_for_delivery' && worded === 'ready_for_pickup') return undefined;
  if (mapped === 'out_for_delivery' && (worded === 'customs' || (worded === 'in_transit' && CUSTOMS.test(description)))) return undefined;
  // JS Express's notes on its sea line take the stage its map gives them, none for a forecast.
  if (seaNoteOnRoundCode(code, description)) return jsExpressMappedStage(description);
  return mapped !== 'delivered' || worded === 'delivered' ? mapped : undefined;
}
