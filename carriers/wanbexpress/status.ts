import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, SHARED_WORDINGS, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { imileMappedStage } from '../imile/status.js';

const STAGES: Readonly<Record<string, Stage>> = {
  DataReceived: 'registered', SupplierDataReceived: 'registered', OriginalWarehouseReceive: 'accepted',
  // WanbExpress collecting the parcel from the sender, hours before its sorting centre's receipt.
  PickUp: 'accepted',
  OriginalWarehouseProcess: 'in_transit', OriginalWarehouseDeparture: 'in_transit',
  LinehaulAgencyReceive: 'in_transit', LinehaulAgencyDeparture: 'in_transit', LinehaulDeparture: 'in_transit',
  // The origin's export inspection, between the line-haul agent's customs declaration and its departure: the journey
  // goes on at origin, as other export clearances read, not the destination's customs.
  CustomsArrival: 'in_transit',
  // The destination's customs agent taking the parcel in, after the flight and before CustomsCleared.
  InCustomsArrival: 'customs',
  // The same agent's clearance done, sent beside the delivering post's own release ("Item was released by Customs").
  InCustomsCleared: 'in_transit',
  LinehaulArrival: 'in_transit', CustomsCleared: 'in_transit', SupplierAndLastMileReceive: 'in_transit',
  // The last-mile depot's departure before the local depot's receipt (LastMileWarehouseReceive) on a parcel to Germany.
  LastMileWarehouseDeparture: 'in_transit',
  // The last-mile depot's handling, as CTT Express's destination branch ("Delegación destino") on a parcel to Spain.
  LastMileWarehouseProcess: 'in_transit',
  LastMileWarehouseReceive: 'in_transit', LastMileInTransit: 'in_transit', LastMileOutForDelivery: 'out_for_delivery', LastMileDeliveryReady: 'out_for_delivery',
  LastMileDeliveryFailed: 'failed_attempt', LastMileDeliveryTried: 'failed_attempt', LastMileWaitForCollection: 'ready_for_pickup',
  LastMileDelivered: 'delivered',
  // The parcel in the destination country, the last-mile partner's receipt and its facilities, and the hand-over to it.
  DestinationCountryArrival: 'in_transit', LastMileReceive: 'in_transit', LastMileHandOver: 'in_transit',
  // The way back, each scan of which WanbExpress files as a return whatever its words, such as DHL's rows from the end
  // of the storage period on. RETURN_ARRIVED holds the words that end it.
  LastMileReadyReturn: 'exception', LastMileReturn: 'exception', LastMileReturnReceive: 'exception', OriginalWarehouseReturn: 'exception',
  LastMileLost: 'exception',
};

/** WanbExpress's codes for the way back. The first comes with the last attempt, before the parcel leaves for its sender. */
export const RETURN_CODES: ReadonlySet<string> = new Set(['LastMileReadyReturn', 'LastMileReturn', 'LastMileReturnReceive', 'OriginalWarehouseReturn']);

// Words under those codes that say the sender has the parcel back, by `normalizeStatusWording` wording. DHL's is the
// return reaching the sender's warehouse.
const RETURN_ARRIVED: ReadonlySet<string> = new Set([
  'parcel returned to the sender', 'back to sender: delivered to sender', 'item has been returned to the warehouse', 'returned',
  'the shipment has been delivered directly from the parcel center to the business customer.',
]);
// A partner's delivery under those codes is the return's, whatever its words for it.
const RETURN_DELIVERED = /^(?!.*\b(?:not|n't|undelivered|will|to) be delivered\b)(?!.*\bnot delivered\b).*\bdelivered\b/;

// The last-mile partners' scans relayed without a code, by `normalizeStatusWording` wording: a US
// partner's between its receipt and the delivery run, DHL's in Germany and InPost's in the UK.
// Null marks a line that moves nothing.
const UNCODED: ReadonlyMap<string, Stage | null> = new Map<string, Stage | null>([
  ['in processing at transit facility.', 'in_transit'],
  // An acceptance scan relayed between the sorting centre's processing and its departure: the journey goes on.
  ['a-scan: shipment in international transit', 'in_transit'],
  // A US partner's departure from its destination hub, before its warehouse receives the parcel (LastMileWarehouseReceive).
  ['departed destination hub', 'in_transit'],
  // The same partner's departure from its facility and its local facility's receipt before the delivery run.
  ['parcel departed from facility.', 'in_transit'],
  ['parcel received by local facility.', 'in_transit'],
  ['parcel received by transit facility.', 'in_transit'],
  // The same partner's destination facility taking the parcel in, at the second of its own line coded 67, before the round.
  ['parcel received by destination facility.', 'in_transit'],
  ['in transit to next facility.', 'in_transit'],
  // Posti's booking of a pickup point or locker for the item, sent before its sorting there: the journey goes on.
  ['the item has a reservation at a posti outlet or posti parcel locker.', 'in_transit'],
  // Posti's transport label with its reason after it, joined by a comma or a dot, after its sorting: the label is the
  // scan, as Posti's map reads it, and the pick-up it explains is no new acceptance.
  ['the item is in transport,the item was picked up from the original location and is on its way to be sorted.', 'in_transit'],
  ['the item is in transport. the item was picked up from the original location and is on its way to be sorted.', 'in_transit'],
  ['in transit to next facility', 'in_transit'],
  // SpeedX's way to the delivering facility and its arrival there, at the same second as its lines coded 57112 and 57101.
  ['in transit to destination facility', 'in_transit'],
  ['arrival at destination facility', 'in_transit'],
  // Its processing there days later, at the same second as its line coded 57102, before its way on to another facility.
  ['processing at designated facility', 'in_transit'],
  // USPS's notice of a parcel still moving but behind its expected day.
  ['in transit, arriving late', 'in_transit'],
  // USPS's shipping partner on a line into the United States, after the sorting centre's departure and before the
  // line-haul agent's receipt and the flight: its pickup and its facility's arrival and departure, the journey going on.
  ['picked up by shipping partner', 'in_transit'],
  ['arrived shipping partner facility', 'in_transit'],
  ['departed shipping partner facility', 'in_transit'],
  ['in transit to the next facility', 'in_transit'],
  ['the package is being transferred to the next facility', 'in_transit'],
  ['the shipment has been processed in the parcel center of origin', 'in_transit'],
  ['the shipment arrived in the region of recipient and will be transported to the delivery base in the next step.', 'in_transit'],
  // Held at the delivery base for another day: no round, so no attempt.
  ['the shipment has been postponed and will probably be delivered on the next working day', 'in_transit'],
  // DHL's round that missed the parcel for DHL's own reasons: nobody came to the door, so no attempt either, as DHL's map has it.
  ['your shipment could unfortunately not be delivered today due to unexpected circumstances such as illness, accident, or overtime. a new delivery attempt will be made on the next business day.', 'in_transit'],
  ['the shipment has been loaded onto the delivery vehicle. delivery is expected to take place today.', 'out_for_delivery'],
  // The same loading in WanbExpress's shorter English, at the second of DHL's German line for it.
  ['the shipment has been loaded onto the delivery vehicle.', 'out_for_delivery'],
  // WanbExpress's English at the second of DHL's German line that the branch holds the parcel from the next working
  // day, after a missed delivery: that line stages it, and this one, worded as a round, moves nothing.
  ['being delivered.', null],
  // After the sorting centre's departure, before the partner that delivers it takes the parcel.
  ['parcel is ready for hand over to distributor', 'in_transit'],
  // A partner's pre-advice, at the instant WanbExpress records the parcel's data, before its sorting centre has it.
  ["order information received. we're expecting your parcel to arrive with us.", 'registered'],
  // A partner's record of the parcel's data, minutes after WanbExpress's own (DataReceived), before the sorting centre has it,
  // and its upload and processing of that data, seconds after WanbExpress's own and weeks before the sorting centre's receipt.
  // The bare "Processed" moves nothing: it keeps the data's stage there and the journey's elsewhere.
  ['shipment data received', 'registered'],
  ['shipment data uploaded', 'registered'],
  ['processed', null],
  // WanbExpress getting ready to collect from its customer, the sender: its sorting centre does not have the parcel yet.
  ['preparing for customer collection', 'registered'],
  // InPost's lines on a parcel to the UK before WanbExpress's sorting centre takes it in: the parcel on its
  // way to InPost and expected from its sender, then the parcel in hand, and notes on the recipient's account settings
  // and on the locker they chose.
  ['your parcel is on its way to inpost. please check back for updates', 'registered'],
  ["we're expecting your parcel from your sender. we will provide updates here once we receive it", 'registered'],
  ['we have your parcel. please check back for updates', 'accepted'],
  ["we'll apply your my account preferences to this parcel delivery", null],
  ['your parcel will be delivered to your chosen inpost locker. we will send you a collection code when your parcel can be collected', null],
  // DHL's note, relayed without a code between the flight's departure and arrival, that the recipient chose a preferred
  // place for the parcel: an instruction, not a scan.
  ['a preferred location was designated as a reception option for this shipment.', null],
  // A partner's pre-advice in other words, at the instant of the parcel's data; its sorting centre's arrival, also sent
  // under SupplierAndLastMileReceive; and its courier calling the recipient at the minute of an attempt.
  ['your parcel will soon be handed over to us! it is being prepared by the sender.', 'registered'],
  ['shipment arrived at the sorting centre', 'in_transit'],
  // Colissimo's English for its transit between its platforms, relayed without a code at the second of its French line.
  ['your parcel is transiting through our logistics platforms.', 'in_transit'],
  // A Dutch partner's English copy of its departure from its sorting centre, sent beside its own line coded 200.
  ['departed from the sorting center', 'in_transit'],
  // A last-mile partner's sorting centre taking the parcel in, relayed without a code at the minute of its acceptance,
  // and in shorter words.
  ['your shipment has arrived at sorting center', 'in_transit'],
  ['arrived at sorting center', 'in_transit'],
  // Cainiao's last mile, relayed without the codes AliExpress sends the same lines under: the order created with the
  // parcel's data (CREATE_ORDER_CES), its sorting centre's dispatch (SC_OUTBOUND), and the delivery carrier taking the
  // parcel from it (SL_ACCEPT), the journey going on, not the sender's handover.
  ['shipment order created', 'registered'],
  ['your shipment has been processed at sorting center and ready for shipping', 'in_transit'],
  ['your shipment has been accepted by delivery carrier', 'in_transit'],
  // The handover to DPD for the last mile, after the destination's customs clearance.
  ['parcel handed to dpd', 'in_transit'],
  // Hermes's note that the parcel is on its way to it, relayed between the sorting centre's processing and departure,
  // as Hermes Germany's own tracker reads it.
  ['die sendung wird an hermes weitergeleitet. weitere informationen folgen, sobald uns die sendung erreicht hat.', 'in_transit'],
  // Hermes's pre-advice, at the second of the sorting centre's processing, read as Hermes Germany's own tracker reads it.
  ['die sendung wurde hermes elektronisch angekündigt. weitere informationen folgen, sobald hermes die sendung erhalten hat.', 'registered'],
  ['consignee contacted', null],
  // The partner's note that the recipient changed the delivery address, at the minute of a failed attempt and before the
  // parcel goes to a pickup point: it moves nothing, so the attempt keeps the stage.
  ['your shipment address has been updated successfully , we wil arrange delivery according to new address', null],
  // The origin's processing centre taking the parcel in, collecting it and sending it on, after the sorting
  // centre's departure and before the line's.
  ['arrive at processing center', 'in_transit'],
  ['processing center collecting', 'in_transit'],
  ['delivery from processing center', 'in_transit'],
  // The destination's customs taking the parcel in, an hour before its line coded CustomsCleared.
  ['arrive dest customs', 'customs'],
  // The airline's freight station has the cargo ready for the line's agent to collect, not for the recipient.
  ['the freight station has issued a pick-up notice', 'in_transit'],
  // The last-mile partner's collection after the clearance, its transit centre's dispatch and its distribution
  // centre's arrival before the round: the collection is the journey going on, not a new acceptance.
  ['the parcel has been successfully picked up and is being prepared for transportation.', 'in_transit'],
  ['the parcel is dispatched from the transit center to the next destination', 'in_transit'],
  ['the parcel arrives at the distribution center and is prepared for transport to the next destination.', 'in_transit'],
  // iMile's run in Germany that ended before it reached the parcel: no door was tried, so a delay, not an attempt.
  ['<route not completed>', 'in_transit'],
  // A connecting airport's arrival and departure, relayed without a code beside the line-haul's coded copies: the
  // journey goes on.
  ['parcel arrives at transit airport, parcel arrival', 'in_transit'],
  ['parcel is leaving transit airport, parcel leaving port', 'in_transit'],
  // The British last mile's record of the parcel's data, at the minute of its depot's receipt and again after the round.
  ['shipment data processed', null],
  // A shipment processed without a code: the journey goes on.
  ['shipment processed', 'in_transit'],
  // The UK partner's depot receipt, sent under SupplierAndLastMileReceive and relayed again without a code at the
  // minute of Royal Mail's own mail-centre scan: the journey goes on.
  ['shipment received in depot', 'in_transit'],
  // The delivering partner's smaller depot taking the parcel in, in the second of Evri's own scan at its depot: "outbound" is
  // the leg to the recipient, not a departure.
  ['outbound receipt at sub depot', 'in_transit'],
  // The German partner's hub processing and receipt, relayed without a code beside Hermes's own sort, before the
  // depot's departure (LastMileWarehouseDeparture): the journey goes on.
  ['processed at hub', 'in_transit'],
  ['shipment received', 'in_transit'],
  // The Hungarian partner's hub taking the parcel in, after the clearance.
  ['arrived to hu hub', 'in_transit'],
  // Landmark Global's facility sending the parcel on and grouping it with others, relayed without a code minutes after
  // its incoming scan there (SupplierAndLastMileReceive): the journey goes on.
  ['outgoing scan at facility', 'in_transit'],
  ['grouped at landmark facility', 'in_transit'],
  // A sorting centre's processing after the import clearance, in WanbExpress's English beside the partner's own row.
  ['your shipment is in process at sorting center', 'in_transit'],
  // CTT Express's rows in Spain, relayed without a code: its provisional receipt of the parcel after the import clearance,
  // in the second of its pending receipt, then its transit branch, the journey going on.
  ['recepción provisional', 'in_transit'],
  ['delegación de tránsito,te entregaremos tu envío lo antes posible.', 'in_transit'],
  ['delegación de tránsito. te entregaremos tu envío lo antes posible.', 'in_transit'],
  ['en tránsito', 'in_transit'],
  // DPD Poland's record of the parcel's data, then Evri's pre-advice, before either has the parcel.
  ['registered parcel data, parcel not dispatched yet', 'registered'],
  ['we’re expecting a parcel for you. you’ll be notified when we have delivery information.', 'registered'],
  // Evri's receipt after the flight and another partner's courier collecting the parcel after the import clearance.
  ['we have now received your parcel.', 'in_transit'],
  ['parcel collected by courier', 'in_transit'],
  // Pactic's note that the parcel is at a parcel shop, before the recipient takes it there.
  ['drop-off point, parcel is in drop-off point or parcel shop', 'ready_for_pickup'],
  // A Greek partner's rows: its depots' scans, then the attempt that failed and the parcel kept for the recipient to collect.
  ['arrival scan', 'in_transit'],
  ['departure scan', 'in_transit'],
  ['unsuccessful delivery', 'failed_attempt'],
  ['prepared for self-collecting by consignee', 'ready_for_pickup'],
  // Sagawa's rows in Japan: its collection after the clearance, the way, the delivering branch holding the parcel, the round.
  ['集荷', 'in_transit'],
  ['輸送中', 'in_transit'],
  ['保管中', 'in_transit'],
  ['配達中', 'out_for_delivery'],
  // DPD's lines on a parcel to the UK: the hub, the depot, then the round, first for the day and then for its hour.
  ["we're processing your parcel at our hub", 'in_transit'],
  ["your parcel is at the delivery depot and we'll let you know when it's out for delivery", 'in_transit'],
  ['your parcel is on its way to you today', 'out_for_delivery'],
  // Evri's courier holding the parcel on the day of the round, as Evri's own tracker files it.
  ['the item has been received by the courier and will be out for delivery soon.', 'out_for_delivery'],
  // InPost's in the UK: its hub, a repackaging, the depot, the chosen locker still to be reached and a delay's notice.
  ['your parcel is at our national hub', 'in_transit'],
  ['your parcel has arrived at your delivery depot', 'in_transit'],
  ['your parcel is on its way to yodel. please check back for updates', 'registered'],
  ['there has been a delay please contact your retailer for more information', null],
  // Evri's lines beside its own coded rows: the depots', and the round's hour, which moves nothing.
  ['parcel processed at the hub', 'in_transit'],
  ['parcel processed at the depot', 'in_transit'],
  ['eta of delivery', null],
  // Hermes's lines in Germany: the parcel shop's receipt at the minute of the hand-over there, and a sorting slip.
  ['received at local depot: paketshop', 'ready_for_pickup'],
  ['processed at local depot: sorting error occurred', 'in_transit'],
  // DHL's: a parcel on its way to it, one sent on, then the branch that will hold it after a missed delivery, and a notice to the recipient.
  ['the shipment is in transit to dhl.', 'in_transit'],
  ['the shipment was prepared for onward transport.', 'in_transit'],
  ['germany, delivery not possible. forwarding in postal retail outlet', 'failed_attempt'],
  ['germany, ready for pickup next business day', 'in_transit'],
  ['the shipment will be delivered, and the recipient has been notified.', null],
  // Colissimo's French lines: its platforms, its local sorting site and the site that prepares the round.
  ['votre envoi est en transit sur nos plateformes logistiques.', 'in_transit'],
  ['votre envoi est en cours de traitement sur le site de tri local.', 'in_transit'],
  ['votre envoi est sur son site de distribution. nous le préparons pour le mettre en livraison.', 'out_for_delivery'],
  // iMile's receipt of the parcel from the line.
  ['transferred to imile or the local carrier', 'in_transit'],
  // GOFO's, UniUni's and SpeedX's facilities in North America before the round.
  ['arrived at gofo delivery station', 'in_transit'],
  ['arrived at gofo regional hub', 'in_transit'],
  ['departed gofo regional hub', 'in_transit'],
  ['loaded on vehicle', 'in_transit'],
  // DHL eCommerce's hand-over to the American last mile, in its capitals, and USPS's sorting after it.
  ['tendered to delivery service provider, allow 1-3 days for updates for packages within the us', 'in_transit'],
  ['processed through usps sort facility', 'in_transit'],
  // DHL eCommerce's way between its facilities, and its label, written as the sorting centre
  // receives the parcel in China.
  ['departure origin dhl ecommerce facility', 'in_transit'],
  ['arrival destination dhl ecommerce facility', 'in_transit'],
  ['label created', 'registered'],
  ['your parcel has been assigned to a delivery driver', 'in_transit'],
  ['dispatch to', 'in_transit'],
  // The way between a line's airports, and the partners' depots in France and the UK.
  ['your shipment has departed from the transit origin', 'in_transit'],
  ['your shipment has arrived at the transit destination', 'in_transit'],
  ['manifest created', 'in_transit'],
  ['handled by local carrier', 'in_transit'],
  ['arrived at delivery centre', 'in_transit'],
  ["we've received this parcel at the hub and will be sorted to the customers delivery depot", 'in_transit'],
  ['this parcel has been dispatched from the hub', 'in_transit'],
]);

// The round in the UK with the hours it gives the recipient: DPD's sentence, and Evri's in its long and its short words.
const UK_ROUND_HOUR = /^(?:your local courier will deliver your parcel between \d{1,2}:\d{2} and|delivery \d{1,2}:\d{2} -) \d{1,2}:\d{2} today$/;

// Partners' lines WanbExpress files under a code their words contradict, by code and `normalizeStatusWording` wording
// without iMile's 【】 station name in front: a round filed as waiting for collection, hours before its delivery, a
// parcel filed as waiting for collection while the partner says it will tell when it is, or while USPS's delivering post
// office takes it in before the round, and the courier's round filed as transit. Under the round's own code
// (LastMileDeliveryReady) come lines from before it: iMile naming the delivery associate hours before the run, Relay's
// route booked for the parcel, its code `scheduled`, sent in the small hours, GOFO's depot in the Netherlands
// preparing the parcel, minutes before its round, and Evri's van leaving for the courier at night, before the local depot.
const CODED: ReadonlyMap<string, Stage> = new Map(([
  ['LastMileWaitForCollection', 'out of delivery', 'out_for_delivery'],
  ['LastMileWaitForCollection', 'your package has been processed by the courier. we will notify you when it is ready for pickup at the point.', 'in_transit'],
  ['LastMileWaitForCollection', 'arrival at post office', 'in_transit'],
  ['LastMileInTransit', 'out for delivery, parcel is at courier, delivery expected soon.', 'out_for_delivery'],
  ['LastMileDeliveryReady', 'dispatch task assigned to da.', 'in_transit'],
  ['LastMileDeliveryReady', 'scheduled for delivery', 'in_transit'],
  ['LastMileDeliveryReady', 'preparing for delivery', 'in_transit'],
  ['LastMileDeliveryReady', 'this parcel is on its way to the courier', 'in_transit'],
] as const).map(([code, wording, stage]) => [JSON.stringify([code, wording]), stage]));

// A German last mile's hubs, in 【】 after its town: "【…】Die Sendung ist bei【…】 angekommen." and "【…】Die Sendung hat【…】
// verlassen. Weiterversand nach【…】".
const GERMAN_HUB = /^(?:【[^【】]{1,60}】 ?)?die sendung (?:ist bei ?【[^【】]{1,60}】 ?angekommen\.?|hat ?【[^【】]{1,60}】 ?verlassen\. weiterversand nach ?【[^【】]{1,60}】\.?)$/;
// J&T Express Germany's parcel back at such a hub after a round: "Ihre Sendung ist zu [… HUB] zurückgekehrt.". It can leave
// for the delivering depot again within minutes, and a return to the sender has rows of its own.
const GERMAN_HUB_AGAIN = /^ihre sendung ist zu ?\[[^[\]]{1,60} hub\] ?zurückgekehrt\.?$/;

/**
 * A scan's stage by its code, else by the partners' sentences: the tracker relays the last-mile
 * partner's scans in the partner's words, iMile's on a parcel to Germany, most without a code.
 * Null marks a scan that moves nothing.
 */
export function wanbStage(code: string | null, wording: string): Stage | null | undefined {
  const normalized = normalizeStatusWording(wording);
  const coded = code ? CODED.get(JSON.stringify([code, normalized.replace(/^【[^】]*】\s*/, '')])) : undefined;
  if (coded) return coded;
  if (code && RETURN_CODES.has(code) && (RETURN_ARRIVED.has(normalized) || RETURN_DELIVERED.test(normalized))) return 'returned';
  if (code && Object.hasOwn(STAGES, code)) return STAGES[code];
  if (!code && UNCODED.has(normalized)) return UNCODED.get(normalized);
  if (!code && (GERMAN_HUB.test(normalized) || GERMAN_HUB_AGAIN.test(normalized))) return 'in_transit';
  if (!code && UK_ROUND_HOUR.test(normalized)) return 'out_for_delivery';
  return (code ? undefined : SHARED_WORDINGS.get(normalized)) ?? imileMappedStage('', wording);
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => wanbStage(code, wording) ?? undefined, gaps: [],
  gapNote: (code, wording) => (wanbStage(code, wording) === null
    ? 'A line that moves nothing, such as a booked flight or delivery day: the parcel keeps the stage it had.' : undefined),
};
