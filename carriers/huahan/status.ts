import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { chinaPostDestinationStage, chinaPostRelayedStage } from '../china-post/status.js';
import { yweMappedStage } from '../ywe/status.js';

// The origin milestone codes are documented by getCargoTrack. The web tracker
// adds the origin airport's receipt (AP), the flight and clearance milestones,
// JY for the hand-off to the destination carrier, and codes for that carrier's
// out-for-delivery (CB), delivery-point arrival (PB) and delivery (CC) scans.
// IA covers that carrier's other scans, and CA its depot scans: the map reads
// the wordings seen, the shared rules the rest.
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['IR', 'registered'], ['AF', 'accepted'], ['DF', 'in_transit'], ['GG', 'in_transit'], ['BG', 'in_transit'],
  ['AP', 'in_transit'], ['QF', 'in_transit'], ['QG', 'customs'], ['LD', 'in_transit'], ['YG', 'in_transit'], ['JY', 'in_transit'],
  ['CB', 'out_for_delivery'], ['PB', 'ready_for_pickup'], ['CC', 'delivered'],
]);
// Scans under IA, relayed without a code or under a tracking provider's own code: HuaHan's
// milestones in its English words, "Data processed" between departures from the origin
// facility, then the destination carrier's scans, after the hand-off, in its words.
const WORDINGS: ReadonlyMap<string, Stage> = new Map([
  ['shipment information received', 'registered'],
  ['arrived at origin facility', 'accepted'],
  ['departed from origin facility', 'in_transit'],
  ['transfer to origin airport', 'in_transit'],
  ['the shipment is still in the process of arranging flights', 'in_transit'],
  ['export customs clearance completed', 'in_transit'],
  ['departed from airport of origin', 'in_transit'],
  ['import customs clearance started', 'customs'],
  ['arrived at destination airport', 'in_transit'],
  ['import customs clearance completed', 'in_transit'],
  ['has been given to local carrier', 'in_transit'],
  // The Spanish last mile's first station, its label and its sentence without a space between.
  ['aceptación de envíoenvío recibido en estación por primera vez', 'in_transit'],
  // PostNord's scan on the way after the hand-off, relayed under IA, as PostNord words it with or without a full stop.
  ['the shipment item is under transportation', 'in_transit'],
  ['the shipment item is under transportation.', 'in_transit'],
  ['data processed', 'in_transit'],
  // The arrival at the destination's processing centre after the flight, under ND or JY, and a transit airport's
  // operation centre holding the parcel for its next flight.
  ['arrived at overseas processing center.', 'in_transit'],
  ['arriving at airport operation center waiting for flight.', 'in_transit'],
  // The line to DHL, relayed under ND, and the hand-over to the service provider's warehouse (交仓), under IA.
  ['the shipment is in transit to dhl.', 'in_transit'],
  ['the shipment is in transit to dhl', 'in_transit'],
  ['transferred to service provider(交仓）', 'in_transit'],
  ['we will pick up your parcel from the sender soon.', 'registered'],
  // CTT Express's notice of the parcel coming, relayed while HuaHan still has it in China, alone or after its international
  // leg (its code 3900), and its record of the manifest, minutes before it.
  ['pendiente de recepción en ctt express', 'registered'],
  ['en tránsito internacional. pendiente de recepción en ctt express', 'registered'],
  ['manifestado', 'registered'],
  // The Danish last mile's label, before it has the parcel.
  ['forsendelse er oprettet, afventer registrering', 'registered'],
  // CTT Express's parcel sent on after it took it in, relayed under IA in its Spanish.
  ['enviado, tu envío está en camino', 'in_transit'],
  // The destination carrier's label and its scan, relayed under IA: the parcel leaving a hub.
  ['in transit, departure from hub', 'in_transit'],
  // The destination carrier's scan on the way after the hand-off, relayed under ND in Chinese (运输中), on the line to
  // CTT Express.
  ['运输中', 'in_transit'],
  // DHL's record of the sender's data, relayed without a code before or after HuaHan's receipt in China, and the
  // order's electronic data in Chinese: records of data, not movements.
  ['the instruction data for this shipment have been provided by the sender to dhl electronically.', 'registered'],
  ['the instruction data for this shipment have been provided by the sender to dhl electronically', 'registered'],
  ['货物电子信息已经收到', 'registered'],
  // A destination carrier's record of the parcel's data, a minute after the origin facility's arrival.
  ['parcel information received.', 'registered'],
  // The same record in English, between the shipment's data and the origin facility's arrival, or a second after that
  // arrival in other words.
  ['electronic item data received', 'registered'],
  ['the electronic information of the goods has been received', 'registered'],
  // Evri's rows on the line to the UK, relayed without their apostrophes: its notice that it expects the parcel, while
  // HuaHan still has it in China; its gateway taking the parcel over from HuaHan, which accepted it in China; and its
  // collection after the origin airport's receipt, under IA.
  ['were expecting your parcel to arrive with us soon and well update your tracking once weve received it', 'registered'],
  ['parcel accepted by evri gateway', 'in_transit'],
  ['weve collected your parcel', 'in_transit'],
  ['ready to ship, parcel received and processed', 'in_transit'],
  ['shipped', 'in_transit'],
  ['change of delivery address', 'in_transit'],
  ['the parcel is in the central warehouse waiting to be processed.', 'in_transit'],
  ['in transit, shipment arrived to sorting centre / shipment in the sorting centre', 'in_transit'],
  ['shipment arrived to the sorting centre / in the sorting centre', 'in_transit'],
  ['in transit', 'in_transit'],
  ['the parcel is on the way to the local warehouse.', 'in_transit'],
  ['in transit, shipment remained at sorting hub', 'in_transit'],
  ['in transit, arrived to hu hub', 'in_transit'],
  ['in transit, parcel has entered the linehaul network.', 'in_transit'],
  ['in transit, picked up | einrollung', 'in_transit'],
  ['in transit, scanned by dpd at parcel delivery centre.', 'in_transit'],
  ['in transit, at parcel delivery centre.', 'in_transit'],
  // The destination carrier's departure from its first depot, days after its receipt.
  ['in transit - departure', 'in_transit'],
  ['the courier will deliver the parcel soon. additional details are available in the sameday app, email or sms.', 'out_for_delivery'],
  // The same line's central and local warehouses, and a locker too full to take the parcel on the round, the missed
  // round as Sameday's own map has it, which goes to another pickup point at the recipient's request.
  ['the parcel has arrived in the central warehouse. as soon as it is processed it will go to the local warehouse.', 'in_transit'],
  ['the parcel is in the local warehouse and is to be processed soon.', 'in_transit'],
  ['the parcel is in the local warehouse and will be processed shortly.', 'in_transit'],
  ['the delivery point is busy. we will try loading your parcel again later, and get back to you with news.', 'failed_attempt'],
  ['in transit, delivery address changed upon addressees request', 'in_transit'],
  ['we have redirected your parcel to the nearest available pickup point. we will let you know when you can collect it.', 'in_transit'],
  ['delivery attempted', 'failed_attempt'],
  ['delivery attempted, unfortunately we have not been able to deliver your parcel. pickup parcelshop delivery after first delivery attempt.', 'failed_attempt'],
  ['awaiting pickup, parcel was deposited in pickup parcel station', 'ready_for_pickup'],
  // The destination post's return of a parcel its recipient refused, relayed under UH: the scans after it are the way back.
  ['returned to sender - item refused by addressee', 'returned'],
  // Landmark Global's scans on the line to bpost: its record of the sender's data, then its
  // depot's scans after the hand-off. The outgoing scan, which HuaHan puts under CB, sends the
  // parcel on to the destination network days before a delivery round.
  ['shipment data uploaded', 'registered'],
  ['incoming scan at facility', 'in_transit'],
  ['outgoing scan at facility', 'in_transit'],
  // HuaHan's own departure to the next facility, which it puts under CB while the parcel is still in China.
  ['shipment is in transit to next facility', 'in_transit'],
  ['out for delivery (on the way)', 'out_for_delivery'],
  ['delivery attempt (delivery not possible)', 'failed_attempt'],
  // The British line's partner before Royal Mail's own scans: its depot taking the parcel in, under IA, and its round,
  // relayed without a code.
  ['shipment received in depot', 'in_transit'],
  ['out for delivery', 'out_for_delivery'],
  // HuaHan's transfer warehouse in Chinese, and an American partner's scans it relays, written
  // ahead while the parcel is still in China: a hand-off to come, not the parcel's acceptance.
  ['货物离开操作中心', 'in_transit'],
  ['picked up by shipping partner', 'in_transit'],
  ['arrived shipping partner facility', 'in_transit'],
  // China Post's receipt on the postal line, after HuaHan's own acceptance: the hand-over to the post. Its exchange
  // office in China taking the parcel in, relayed without a code in English, after the departure from the origin
  // facility and before the airport.
  ['中国邮政已收取邮件', 'in_transit'],
  ['parcel arrived at exchange office', 'in_transit'],
  // The postal line's sorting centre in China, its words after "sorting centre": taking the parcel in, without a code,
  // after HuaHan's departure from its origin facility, moving it on, under ND, and sending it on, without a code, days
  // before the flight.
  ['sorting centre, item received', 'in_transit'],
  ['sorting centre, item in transit', 'in_transit'],
  ['sorting centre, item dispatched.', 'in_transit'],
  // HuaHan's transfer warehouse taking the parcel in after its departure from the origin facility,
  // and sending the shipments on before the export declaration; on another line, its collection
  // there and its shipping out a day or two later, before the departure to the next facility.
  ['shipment received', 'in_transit'],
  ['shipments were sent', 'in_transit'],
  ['parcel has been collected.', 'in_transit'],
  ['parcel has been shipped out of the warehouse.', 'in_transit'],
  ['parcel has been shipped out of the warehouse', 'in_transit'],
  // The same line's departure to the service provider, before the hand-over to the airline, and the
  // import clearance after the flight lands, relayed without a code.
  ['parcel departed from facility to service provider.', 'in_transit'],
  ['the goods are clearing customs', 'customs'],
  // A destination post's scans after the hand-off: its posting record of the parcel HuaHan gave it,
  // not the parcel's acceptance, its exchange office's departure and arrival, its transport, its
  // notice of the coming delivery, and two rounds that did not deliver, under FI.
  ['posting/collection', 'in_transit'],
  ['departure to country of destination', 'in_transit'],
  ['arrival from abroad', 'in_transit'],
  ['in transport', 'in_transit'],
  ['your shipment has arrived at the postal operator of the country of destination and will be delivered in the coming days.', 'in_transit'],
  ['unsuccessful (physical) delivery', 'failed_attempt'],
  ['not delivered - addressee not present- message left', 'failed_attempt'],
  // An American courier's scans after the hand-off at the destination: its departure from a facility, under IA, then
  // its local facility taking the parcel in and its round, relayed without a code.
  ['parcel departed from facility.', 'in_transit'],
  ['parcel received by transit facility.', 'in_transit'],
  ['parcel received by destination facility.', 'in_transit'],
  ['parcel received by local facility.', 'in_transit'],
  ['parcel is out for delivery.', 'out_for_delivery'],
  // Canada Post's scans on the Canadian line after its customs release, under IA and ND: its processing plant's scan and its
  // transfer on.
  ['item processed', 'in_transit'],
  ['item in transit', 'in_transit'],
  // The destination carrier's round, relayed without a code.
  ['item out for delivery', 'out_for_delivery'],
  // The French last mile's steps in AliExpress's words, its label then its sentence: its receipt and its sorting centre, under IA, the
  // day after the hand-off, then its round, without a code.
  ['delivery carrier accepted, your shipment has been accepted by delivery carrier', 'in_transit'],
  ['sorting center inbound, your shipment has arrived at sorting center', 'in_transit'],
  ['out for delivery, your shipment is out for delivery', 'out_for_delivery'],
  // The Mexican last mile's round, relayed without a code.
  ['shipment is out with courier for delivery', 'out_for_delivery'],
  // USPS's delivery office taking the parcel in, under CA, the day before its delivery.
  ['arrived at post office', 'in_transit'],
  // The local carrier's sorting centre, under CA, the day after HuaHan gave it the parcel.
  ['processed at the sorting center', 'in_transit'],
  // An American partner's first hub, under CA, after the import clearance: the start of its leg, not a step in China.
  ['arrived at origin hub', 'in_transit'],
  // The Canadian line's air partner in China, relayed without a code days after HuaHan's departure from its origin facility:
  // its pickup, its transit point, its shipment to the airport and the export release, then the flight's arrival in Canada
  // and the import clearance under way. HuaHan accepted the parcel first, so the pickup is a hand-over on the way.
  ['picked up', 'in_transit'],
  ['consignment received at transit point', 'in_transit'],
  ['shipped from the origin site', 'in_transit'],
  ['export released', 'in_transit'],
  ['flight arrived', 'in_transit'],
  ['under clearance', 'customs'],
  // Canada Post taking the parcel from customs, and leaving its processing plant.
  ['item was released by customs and is now with canada post for processing', 'in_transit'],
  ['item departed', 'in_transit'],
  // The export carrier's receipt in Shenzhen, relayed without a code a day after HuaHan's departure from its origin
  // facility: a hand-over on the way, as the Canadian line's pickup is.
  ['carrier received the shipment', 'in_transit'],
  // Its departure from the operations centre in capitals, after that receipt.
  ['goods leave the operations center', 'in_transit'],
  // An Italian courier's transit scan after the hand-off, under IA.
  ['in transito, la spedizione è in transito', 'in_transit'],
  // Deutsche Post's letter centre processing the item after the hand-off, under IA.
  ['die sendung wurde im briefzentrum bearbeitet.', 'in_transit'],
  // DHL Paket's first parcel center after the hand-off, under IA.
  ['the shipment has been processed in the parcel center of origin', 'in_transit'],
  // Colissimo's logistics platforms and its local sorting site after the hand-off, under IA, each beside Colissimo's own
  // copy of the scan.
  ['votre colis est en transit sur nos plateformes logistiques.', 'in_transit'],
  ['votre colissimo est en cours de traitement sur le site de tri local.', 'in_transit'],
  // La Poste's own scans of a letter-post item ("Votre envoi"), relayed without their apostrophes, each beside La Poste's
  // copy and read as La Poste reads it: its arrival in France and its logistics platforms, under IA; its local sorting
  // site; its delivery site sorting it into the round, under CA (MD1); La Poste's own delay, which brings the round back
  // as soon as it can, not an attempt at the door (PB1); and the postman's notice left after a missed delivery (MD3).
  ['votre envoi vient darriver en france.', 'in_transit'],
  ['votre envoi est en transit sur nos plateformes logistiques.', 'in_transit'],
  ['votre envoi est en cours de traitement sur le site de tri local.', 'in_transit'],
  ['votre envoi est sur son site de distribution. nous le préparons pour le mettre en livraison.', 'out_for_delivery'],
  ['votre envoi na pas pu être distribué ce jour en raison dune situation indépendante de notre volonté. il sera remis en distribution au plus tôt.', 'in_transit'],
  ['votre envoi na pas pu être distribué ce jour. un avis de passage a été déposé par le facteur dans votre boîte aux lettres.', 'failed_attempt'],
  // La Poste's routing error (ET1), which it puts right: an exception, as La Poste's map reads its own copy.
  ['une erreur sest produite dans lacheminement de votre envoi. nous mettons tout en œuvre pour quil reprenne son parcours et vous prions daccepter nos excuses.', 'exception'],
  // The last mile planning the parcel on a courier's round, relayed without a code before the courier takes it out, in DHL
  // eCommerce's words, which its own map reads as transit.
  ['delivery planned in the route of the courier', 'in_transit'],
  // The same last mile's arrival in the recipient's region, relayed without a code before the courier's round.
  ['arrived in your region', 'in_transit'],
  // GOFO's regional hub taking the parcel in on the American line, under IA at the minute of HuaHan's own code for it,
  // then loading it on a vehicle for the next hub, relayed without a code at the minute of GOFO's own code for that,
  // and leaving the hub, under CB as well as GOFO's code: a departure, not the round, which comes after.
  ['arrived at gofo regional hub', 'in_transit'],
  ['loaded on vehicle', 'in_transit'],
  ['departed gofo regional hub', 'in_transit'],
  // GOFO's station before its round, and the round that found the business closed, a missed delivery as GOFO's map reads it.
  ['arrived at gofo delivery station', 'in_transit'],
  ['delivery exception, business closed.', 'failed_attempt'],
  // SpeedX's facilities on the American line, relayed without a code at the minutes of SpeedX's own codes: its origin
  // facility (52002), the run to the next one (57112), a facility on the way (57113) and the one that delivers (57101, 57102).
  ['processing at origin facility', 'in_transit'],
  ['in transit to destination facility', 'in_transit'],
  ['processing at transit facility', 'in_transit'],
  ['arrival at destination facility', 'in_transit'],
  ['processing at designated facility', 'in_transit'],
  // A service point sending the parcel on, then DHL Paket's region, delivery base and round, as its own map reads them.
  ['in transit, departure from service point', 'in_transit'],
  ['the shipment arrived in the region of recipient and will be transported to the delivery base in the next step.', 'in_transit'],
  ['the shipment has been processed in the delivery base.', 'in_transit'],
  ['the shipment has been loaded onto the delivery vehicle. delivery is expected to take place today.', 'out_for_delivery'],
  // Evri's hub and its courier on the day of the round, as Evri's own tracker files it, relayed with the apostrophes lost.
  ['were processing your parcel at our hub', 'in_transit'],
  ['your item is now with your courier and will be out for delivery soon. well let you know once its on the way.', 'out_for_delivery'],
  // PostNord's rows in Sweden, without a code or under IA and CA: its terminal taking the parcel in after the hand-off, the
  // terminal of the region that delivers it, its round, and the shop that keeps the parcel. PostNord's own codes on the
  // same rows say round and ready for pickup.
  ['we have now received your parcel.', 'in_transit'],
  ['in transit, handed in at postal terminal', 'in_transit'],
  ['in transit, collated', 'in_transit'],
  ['the parcel is at the terminal and is being processed.', 'in_transit'],
  ['the parcel is now on its way to the delivery address.', 'out_for_delivery'],
  ['in transit, handed over to another unit', 'in_transit'],
  ['awaiting pickup, arrived at pickup point', 'ready_for_pickup'],
  // Geniki Taxydromiki's arrival at a service point, a depot on the way there (C_A1): the round or the collection follows.
  ['at post office, arrival at pick up point', 'in_transit'],
  // The Hungarian last mile's: the parcel's data in its system after the hand-over, and the courier's round.
  ['adat bekerült a rendszerbe', 'in_transit'],
  ['kiadva futárnak', 'out_for_delivery'],
]);

// USPS's scan as HuaHan relays it: the event first and the facility after a comma, or the facility first in USPS's
// capitals ("EXAMPLE IL DISTRIBUTION CENTER, Accepted at USPS Facility"), USPS's category before the event ("On the
// Way, …") and its long sentence after an arrow ("… -> Your item arrived at our USPS facility in …"). The facility
// before is letters and spaces, at most 60, so no other wording's opening reads as one.
const uspsRelay = (event: string): RegExp => new RegExp(`^(?:[a-z][a-z ]{0,59}, )?(?:on the way, )?${event}\\b`);

// Milestones in Chinese with the English after them, and lines with a day, a flight, a time or a place.
const PATTERNS: ReadonlyArray<readonly [RegExp, Stage]> = [
  // The English alone of the milestones below, as a tracking provider gives it. The first is the declaration's sentence
  // in the shared spelling (core/status/spelling.ts).
  [/^the package has left the transfer warehouse for the airport, export customs clearance in progress$/, 'in_transit'],
  [/^the parcel has arrived at the airport and is currently being loaded onto a flight; it is scheduled to depart on \d{1,2}$/, 'in_transit'],
  [/^flight delayed; rebooked onto flight \d{1,2}$/, 'in_transit'],
  [/^flight (?:departure|arrival)$/, 'in_transit'],
  [/^currently undergoing customs clearance in the destination country$/, 'customs'],
  // On the way to the airport with the export declaration under way, a routine step before the flight.
  [/^快件从转运仓发出至机场，出口报关中/, 'in_transit'],
  [/^快件抵达机场，预计\d{1,2}号航班飞/, 'in_transit'],
  [/^航班延误，重新配载至\d{1,2}号航班飞/, 'in_transit'],
  [/^目的国清关完成/, 'in_transit'],
  // The pallet broken down after the flight's arrival.
  [/^拆板中/, 'in_transit'],
  [/^departed shipping partner facility\b/, 'in_transit'],
  // USPS's facility scans, the facility after a comma or before it: USPS takes the parcel over from
  // HuaHan, which accepted it in China, and moves it on. Its pre-advice comes while HuaHan still has it.
  [uspsRelay('accepted at usps facility'), 'in_transit'],
  [uspsRelay('arrived at usps facility'), 'in_transit'],
  [uspsRelay('departed usps facility'), 'in_transit'],
  [/^pre-shipment(?: info sent to usps\b|, usps awaiting item$)/, 'registered'],
  // USPS's label for its leg, relayed without a code like its pre-advice: a record of data, not a movement.
  [/^shipping label created\b/, 'registered'],
  // USPS moving the parcel between its facilities, relayed with the facility after the comma left empty.
  [uspsRelay('in transit to next facility'), 'in_transit'],
  // USPS's last steps at the delivery office with the office after the comma: its arrival, under ND; the address it could
  // not deliver to, which USPS's map reads as an attempt; and the return it then processed, under UH.
  [uspsRelay('arrived at post office'), 'in_transit'],
  [uspsRelay('insufficient address'), 'failed_attempt'],
  [uspsRelay('return to sender processed'), 'returned'],
  // The American courier's facility taking the parcel in, named by its code.
  // Evri's scans on the British line, relayed under IA and without a code, with their apostrophes dropped: the parcel at
  // the delivery depot until a round takes it, as Evri's own map reads it, then the round's window for the day.
  [/^your parcel is at the delivery depot and we'?ll let you know when it'?s out for delivery\.?$/, 'in_transit'],
  [/^your local courier will deliver your parcel between \d{1,2}:\d{2} and \d{1,2}:\d{2} today\.?$/, 'out_for_delivery'],
  [/^parcel received by [a-z]{2,6}\d{1,3}\.?$/, 'in_transit'],
  [/^in transit, arriving on time\b/, 'in_transit'],
  // J&T Express Mexico's rows in its English, under ND and IA, with its towns and sites in 【】: a site's arrival, its
  // departure for the next, and its courier's round, which names the courier and the network's phone. The delivery
  // follows the round under CC.
  [/^shipped, 【[^【】]{1,80}】arrival【[^【】]{1,80}】$/, 'in_transit'],
  [/^shipped, 【[^【】]{1,80}】departed【[^【】]{1,80}】shipped for【[^【】]{1,80}】$/, 'in_transit'],
  [/^delivery, (?:【[^【】]{1,80}】){1,2}j&t courier \S.{0,80}? delivering\s*[，,]/, 'out_for_delivery'],
  // iMile's rows on the line it carries from China, with the city in 【】: its receipt there, under IA a day after HuaHan's
  // departure from its origin facility, a hand-over on the way as the export carrier's receipt is, and its departure,
  // without a code.
  [/^your order has been received at 【[^【】]{1,80}】\.?$/, 'in_transit'],
  [/^your order has been shipped from 【[^【】]{1,80}】\.?$/, 'in_transit'],
  // PostNord's shop that keeps the parcel, by its name; its terminals and the country open with "the".
  [/^the parcel has arrived at (?!(?:the|a|an|our|your)\b)\S.{0,80}\.$/, 'ready_for_pickup'],
  // The Hungarian last mile's central warehouse and the depot the round leaves from, the town after the country.
  [/^(?:központi raktárba érkezett|központi raktárat elhagyta|depóba érkezett) ?\(hu - [^()]{1,60}\)$/, 'in_transit'],
  // A sort facility in China after HuaHan's own departure, the city after the wording: "Arrived at Sort Facility SHENZHEN".
  [/^(?:arrived at sort facility|departed facility in) [a-z][a-z .-]{1,40}$/, 'in_transit'],
  // DHL's facilities in Mexico, the town before the country: "Processed at … - Mexico".
  [/^(?:shipment has departed from a dhl facility|processed at|arrived at dhl (?:sort|delivery) facility) \S.{0,60} - mexico$/, 'in_transit'],
];

const GAPS = [{
  wording: 'the parcel was redirected. as soon as it is in the couriers possession, it will be processed as requested.',
  note: "The destination carrier's record of the recipient's redirection, written while the parcel was still in China: it moves nothing, so it keeps the stage of the scan before it.",
}, {
  wording: 'the recipient has selected a packstation as the new delivery address.',
  note: "DHL's record of the recipient's choice of a Packstation, written while the parcel was still in China: it moves nothing, so it keeps the stage of the scan before it.",
}, {
  wording: 'a preferred location was designated as a reception option for this shipment.',
  note: "DHL's record of the recipient's choice of a safe place: it moves nothing, so it keeps the stage of the scan before it.",
}, {
  wording: 'cancellation of parcel rerouting. forwarding to home address',
  note: "DHL's record that the recipient's redirection was cancelled and the parcel goes to the home address, at the minute of its parcel center's scan after the hand-off: it moves nothing, so it keeps the stage of the scan before it.",
}, {
  wording: 'processed',
  note: "Landmark Global's processing of the sender's data at the minute of its upload, relayed without a code before HuaHan's receipt in China: it moves nothing, so it keeps the stage of the scan before it and names no place.",
}, {
  wording: 'shipment data processed',
  note: "The British line's partner recording the parcel's data, after the import clearance and again after the round, relayed without a code: it moves nothing, so it keeps the stage of the scan before it.",
}];
const GAP_WORDINGS = new Set(GAPS.map((gap) => gap.wording));
// The number the parcel was transferred under, given alone: it moves nothing.
const TRANSFER = /^转单[:：]/;
const TRANSFER_NOTE = 'The number the parcel was transferred under, given alone without a code: it moves nothing, so it keeps the stage of the scan before it.';

/** Whether a scan is a notice relayed without a code: it keeps the stage of the scan before it. */
export const huahanNotice = (code: string, wording: string): boolean => {
  const key = normalizeStatusWording(wording);
  return !code && (GAP_WORDINGS.has(key) || TRANSFER.test(key));
};

// HuaHan's own codes are two capitals; a provider relaying its scans puts its own code on them.
const OWN_CODE = /^[A-Z]{2}$/;
// HuaHan's codes for the destination carrier's scans that its words stage. On the postal line DR
// also carries the destination post's arrivals, ND USPS's facility scans, FI a post's rounds
// that did not deliver and UH USPS's return to the sender.
const CARRIER_SCAN_CODES = new Set(['IA', 'CA', 'DR', 'ND', 'FI', 'UH']);
// HuaHan's codes for the destination carrier's last steps. It also puts CB on USPS's departure
// from a distribution centre, so the relayed words decide when they name a step, the code otherwise.
const LAST_STEP_CODES = new Set(['CB', 'PB', 'CC']);

// On the postal line HuaHan relays China Post's scans in China Post's Chinese, offices in 【】,
// and the destination post's as China Post copies them: China Post's vocabulary reads both.
// On the US line it relays YWE's scans in YWE's words, which YWE's own map reads: a delivery that
// failed and goes "back to the warehouse" is an attempt, not a return to the sender.
function wordingStage(wording: string): Stage | undefined {
  return WORDINGS.get(wording) ?? PATTERNS.find(([pattern]) => pattern.test(wording))?.[1]
    ?? chinaPostRelayedStage(wording) ?? chinaPostDestinationStage(wording) ?? yweMappedStage(wording);
}

function mappedStage(code: string, wording: string): Stage | undefined {
  if (LAST_STEP_CODES.has(code)) return wordingStage(wording) ?? CODES.get(code);
  return CODES.get(code) ?? (!OWN_CODE.test(code) || CARRIER_SCAN_CODES.has(code) ? wordingStage(wording) : undefined);
}

/** A scan's stage: its code or wording in the map, else the shared rules, else nothing. A recorded gap has none. */
export function huahanStage(code: string, wording: string): ClassifiedWording | null {
  const key = normalizeStatusWording(wording);
  if (huahanNotice(code, wording)) return null;
  const stage = mappedStage(code, key);
  if (stage) return { stage, source: 'carrier_map' };
  const classified = classifyWording(wording, 'pending');
  return classified.source === 'none' ? null : classified;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => mappedStage(code ?? '', wording),
  gaps: GAPS,
  gapNote: (code, wording) => (!code && TRANSFER.test(wording) ? TRANSFER_NOTE : undefined),
};
