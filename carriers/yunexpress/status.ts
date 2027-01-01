import type { CarrierEvent, CarrierStatus } from '../../core/result/index.js';
import { languageStageStatus, type ClassifiedStatus } from '../../core/status/index.js';
import { countryCode } from '../../core/time/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { chinaPostEnglish, chinaPostRelayedStage } from '../china-post/status.js';
import { imileRelayedStage } from '../imile/status.js';
import { jtMexicoKey } from '../gzyl/jt-mexico-rows.js';
import statuses from './statuses.json' with { type: 'json' };

const FAILED_ATTEMPT: ClassifiedStatus = { status: 'exception', stage: 'failed_attempt' };

const ENTRIES: ReadonlyArray<readonly [string, ClassifiedStatus]> = [
  ['Shipment information received', { status: 'pending', stage: 'registered' }],
  // The sender's order reaching YunExpress before the parcel does.
  ['Order submitted', { status: 'pending', stage: 'registered' }],
  // The sender's order deleted the day after its data came, before YunExpress had the parcel: nothing moves under
  // the number any more, as with a cancelled order.
  ['The order has been deleted', { status: 'exception', stage: 'exception' }],
  ['Your package is being prepared by the sender and will be handed over to us soon', { status: 'pending', stage: 'registered' }],
  ['Shipment picked up', { status: 'in_transit', stage: 'accepted' }],
  ['Arrived at origin facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed from sort facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment is in transit to next facility', { status: 'in_transit', stage: 'in_transit' }],
  // China's export declaration, before and after the flight is booked: the parcel leaves on its way, held by no
  // customs, as its release ("Clearence processing completed - Export") and other lines' export declarations read.
  ['The country of origin commences customs declaration.', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at the origin international airport', { status: 'in_transit', stage: 'in_transit' }],
  ['Clearence processing completed - Export', { status: 'in_transit', stage: 'in_transit' }],
  ['International flight has departed', { status: 'in_transit', stage: 'in_transit' }],
  // The flight leaving the origin's airport, after the export release.
  ['Departed from AIRPORT', { status: 'in_transit', stage: 'in_transit' }],
  // The landing in the destination country two days after it, on that country's clock.
  ['Arrived at airport', { status: 'in_transit', stage: 'in_transit' }],
  // The connecting flight's departure delayed, days after the international flight left: still on its way.
  ['International connecting flight departure delay', { status: 'in_transit', stage: 'in_transit' }],
  ['International flight has arrived', { status: 'in_transit', stage: 'in_transit' }],
  ['Start Customs Clearence', { status: 'in_transit', stage: 'customs' }],
  ['Collected at Cargo Terminal', { status: 'in_transit', stage: 'in_transit' }],
  ['Clearance processing completed - Import', { status: 'in_transit', stage: 'in_transit' }],
  ['Customs released - Import', { status: 'in_transit', stage: 'in_transit' }],
  ['Customs inspection - Import', { status: 'in_transit', stage: 'customs' }],
  ['In clearance processing - Import', { status: 'in_transit', stage: 'customs' }],
  ['Arrived at the warehouse of Customs Broker', { status: 'in_transit', stage: 'customs' }],
  ['Arrived at sort facility', { status: 'in_transit', stage: 'in_transit' }],
  // The warehouse in China putting the next carrier's label on the parcel: a handling step, as SXW's map reads it.
  ['Change tracking number and relabel', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment is ready for outbound', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed from facility', { status: 'in_transit', stage: 'in_transit' }],
  // The hand-over to the destination's last-mile carrier, not to the recipient.
  ['Delivered to local carrier', { status: 'in_transit', stage: 'in_transit' }],
  // That carrier's first hub after the hand-over, in its words: its origin, not China's.
  ['Arrived at Origin Hub', { status: 'in_transit', stage: 'in_transit' }],
  // OnTrac's first scan in the United States after that hand-over, relayed under its own wording: its origin, not the
  // parcel's acceptance.
  ['Origin Scan', { status: 'in_transit', stage: 'in_transit' }],
  // Israel Post's steps after the flight, in the English its data gives: the landing, its terminal and sorting centre,
  // the office of exchange, the customs release and the sorting after it, then the unit that delivers the parcel.
  ['Landed in Israel', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived Post terminal', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived sorting center', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrival at inward office of exchange', { status: 'in_transit', stage: 'in_transit' }],
  ['Parcel cleared', { status: 'in_transit', stage: 'in_transit' }],
  ['Sorted to delivery point (after Customs)', { status: 'in_transit', stage: 'in_transit' }],
  ['Item received at delivery unit', { status: 'in_transit', stage: 'in_transit' }],
  ['Final delivery', { status: 'delivered', stage: 'delivered' }],
  // OnTrac's later scans, as OnTrac's map reads their codes: the arrival at the facility that delivers the parcel (SFCT),
  // and the loading there (LOAD), an hour before the round.
  ['Arrived at Final Servicing Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Loaded onto vehicle', { status: 'in_transit', stage: 'in_transit' }],
  // SwiftX, the carrier that takes over in the United States, sending the parcel on from its hub to the delivery warehouse,
  // and that warehouse receiving it.
  ['Departed Destination Hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived At Warehouse', { status: 'in_transit', stage: 'in_transit' }],
  // After the hand-over to the last mile: its facility processing the parcel, its hub abroad sending it on, and Czech
  // Post's intake of it, code 21 ("properly posted"), in Czech: a hand-over, not the parcel's acceptance. Czech Post's
  // code 51 ("entered for delivery") comes at the minute its own history says the parcel is being prepared for delivery.
  ['Processing at Designated Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed from overseas hub', { status: 'in_transit', stage: 'in_transit' }],
  // The last mile in Estonia taking the parcel in at its depot, then at the depot that delivers it, hours after the
  // hand-over to it.
  ['Your parcel arrived at our depot', { status: 'in_transit', stage: 'in_transit' }],
  ['Your parcel arrived at our delivery depot', { status: 'in_transit', stage: 'in_transit' }],
  ['21 - Řádně podaná zásilka - do rozhodné doby', { status: 'in_transit', stage: 'in_transit' }],
  ['51 - pořízeno na dodání', { status: 'in_transit', stage: 'in_transit' }],
  // The hand-over to iMile, in the words 4PX gives it too.
  ['Shipment delivered to iMile RDC or Lastmile vendor', { status: 'in_transit', stage: 'in_transit' }],
  // iMile's run that ended before it reached the parcel: no door was tried, so a delay, as WanbExpress relays it too.
  ['<Route not completed>', { status: 'in_transit', stage: 'in_transit' }],
  ['Route not completed', { status: 'in_transit', stage: 'in_transit' }],
  // iMile's driver's reasons after a round out for delivery: the recipient's phone did not answer or was wrong, so the
  // parcel went back to the station undelivered.
  ['<Uncontactable-No Answer/Switched off>', FAILED_ATTEMPT],
  ['<Invalid Number>', FAILED_ATTEMPT],
  // Another of them: the round reached a business that was closed, which iMile's own map reads the same (its code 1003).
  ['<The company/store is closed>', FAILED_ATTEMPT],
  // And one the recipient refused at the door, a failed attempt at iMile too.
  ['<Rejected by Consignee>', FAILED_ATTEMPT],
  // iMile's driver's reason without its brackets, hours after the round out for delivery and before the parcel goes back
  // to the station, as iMile's own map reads it.
  ['User not at home', FAILED_ATTEMPT],
  // A last mile's round that found the recipient out, in English, the hour after its round out for delivery.
  ['Recipient absent at the first passage', FAILED_ATTEMPT],
  // Japan Post's round and, the hour after it with no delivery, the attempt that found the recipient out, which Japan
  // Post's own English words "Absence. Attempted delivery.", in YunExpress's words for them.
  ['Out of delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Attempt to deliver', FAILED_ATTEMPT],
  // After two such attempts, Japan Post moving the parcel for another delivery: at its post office, then at another one.
  ['Redelivery', { status: 'in_transit', stage: 'in_transit' }],
  // The sorting before import customs, and the last-mile carrier's steps it relays up to the delivery round.
  ['Processing at sort facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at destination', { status: 'in_transit', stage: 'in_transit' }],
  ['Handled by local carrier', { status: 'in_transit', stage: 'in_transit' }],
  ['Transport to delivery centre', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at delivery centre', { status: 'in_transit', stage: 'in_transit' }],
  // The last-mile carrier's misrouting, La Poste's among them: it puts the parcel back on its route, and its next scans
  // carry it on to the delivery centre.
  ['Item misrouted or redirected', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at sorting center', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at the sorting center', { status: 'in_transit', stage: 'in_transit' }],
  ['The package left sorting center', { status: 'in_transit', stage: 'in_transit' }],
  ['Package departed from sorting center', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed from the sorting center', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at GOFO Regional Destination Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['The driver is out for delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // GOFO's round in English beside its Italian row with code 208, "Il corriere è fuori per la consegna".
  ['Courier is out for delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // A British last mile's steps: its trailer loaded at the sort, the arrival at its delivery depot, and its driver on
  // the way to the recipient at the minute of its Out for delivery.
  ['Sort - loaded to trailer', { status: 'in_transit', stage: 'in_transit' }],
  // PostNord's loading at a Swedish terminal, relayed without its code, and a last-mile carrier's regional facility.
  ['The shipment item has been loaded.', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at Carrier Regional Destination Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at depot', { status: 'in_transit', stage: 'in_transit' }],
  // The delivering post office receiving the parcel, before its round, and holding it for collection at the
  // recipient's request after it.
  ['Arrived at Post Office', { status: 'in_transit', stage: 'in_transit' }],
  ['Held at Post Office, At Customer Request', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['Driver enroute', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // A European last mile's hub after customs, and its depot before the round.
  ['Arrived at HUB', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at Last Mile Depot', { status: 'in_transit', stage: 'in_transit' }],
  ['Parcel processed at the hub', { status: 'in_transit', stage: 'in_transit' }],
  // GOFO's own scans in the US, read as its codes are: the vehicle is the line haul between its facilities.
  ['Arrived at GOFO Regional Hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed GOFO Regional Hub', { status: 'in_transit', stage: 'in_transit' }],
  ['In Transit to Next Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Loaded on Vehicle', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at GOFO Delivery Station', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed GOFO Delivery Station', { status: 'in_transit', stage: 'in_transit' }],
  ['Out for Delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Departure from the international sorting center', { status: 'in_transit', stage: 'in_transit' }],
  // A European last-mile carrier's steps it relays after the flight, and its return of an item nobody collected.
  ['Departure transit facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Sorting in hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Transport to destination', { status: 'in_transit', stage: 'in_transit' }],
  ['Returned (Unclaimed item)', { status: 'exception', stage: 'exception' }],
  // A European post's round in the same form, its state then what it means in brackets, after the postal operator of
  // the destination took the parcel in and before its delivery to the letterbox.
  ['Out for delivery (On the way)', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Shipment in transit to DHL', { status: 'in_transit', stage: 'in_transit' }],
  // DHL's own lines once it has the parcel in Germany: its data record, its collection after the
  // hand-over, which is no first acceptance, its parcel centres and its vehicles between them.
  ['The instruction data for this shipment have been provided by the sender to DHL electronically', { status: 'pending', stage: 'registered' }],
  // The same record with the carrier's name replaced by "Carrier", as the feed words some DHL lines.
  ['The instruction data for this shipment have been provided by the sender to Carrier electronically', { status: 'pending', stage: 'registered' }],
  ['Pick-up was successful.', { status: 'in_transit', stage: 'in_transit' }],
  ['The shipment has been processed in the parcel center of origin', { status: 'in_transit', stage: 'in_transit' }],
  ['The shipment has been processed in the destination parcel center', { status: 'in_transit', stage: 'in_transit' }],
  // A trunk run's loading or the round's alike; readDhlRoundLoading reads the round's from the scan before it.
  ['Loaded to movement / tour vehicle', { status: 'in_transit', stage: 'in_transit' }],
  // Its vehicle's arrival at the delivery depot, before the loading for the round, and its round that reached no one.
  ['Movement / tour vehicle arrived', { status: 'in_transit', stage: 'in_transit' }],
  ['Not delivered-Consignee could not be reached', FAILED_ATTEMPT],
  // DHL Paket's round in its own English: its delivery region, its van, a round that left the parcel at a post
  // office, and the parcel waiting there, as DHL's own map reads them.
  ['The shipment arrived in the region of recipient and will be transported to the delivery base in the next step.', { status: 'in_transit', stage: 'in_transit' }],
  ['The shipment has been loaded onto the delivery vehicle. Delivery is expected to take place today.', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Delivery not possible. Forwarding in postal retail outlet', FAILED_ATTEMPT],
  ['The shipment is available for pick-up from the retail outlet as of now.', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // DHL Paket's parcels abroad in its English: the export parcel centre, the hand-over to the destination's delivery
  // organisation, its import parcel centre, the delivery depot, a round that found no one and the parcel waiting at a
  // parcel shop, as DHL's own map reads them.
  ['The international shipment has been processed in the export parcel center', { status: 'in_transit', stage: 'in_transit' }],
  ['The shipment will be transported to the destination country/destination area and, from there, handed over to the delivery organization.',
    { status: 'in_transit', stage: 'in_transit' }],
  ['The shipment has left the import parcel center in the destination country/destination area.', { status: 'in_transit', stage: 'in_transit' }],
  ['The shipment is being prepared for delivery in the delivery depot', { status: 'in_transit', stage: 'in_transit' }],
  ['The recipient was not present. The recipient has been notified.', FAILED_ATTEMPT],
  // A round that did not bring the parcel, tried again.
  ['The shipment could not be delivered today.', FAILED_ATTEMPT],
  ['The shipment is ready for collection from a ParcelShop/retail outlet.', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['The shipment is ready for collection from a ParcelShop/retail outlet. Please find more information here.', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // The parcel sent on to the outlet the recipient chose, not ready there yet, as DHL's own map reads both.
  ['The shipment is on its way to the outlet.', { status: 'in_transit', stage: 'in_transit' }],
  ['Available for pickup shortly', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment is in transit to carrier', { status: 'in_transit', stage: 'in_transit' }],
  ['The shipment is in transit to Carrier', { status: 'in_transit', stage: 'in_transit' }],
  ['Preparing for delivery', { status: 'in_transit', stage: 'in_transit' }],
  // A last mile's pickup point that has the parcel only the next working day.
  ['Ready for pickup next business day', { status: 'in_transit', stage: 'in_transit' }],
  // A last mile's delivery with its code for how it was made, and the proof of delivery it uploads the second before, each
  // with the words results give it.
  ['Delivered,handed_to_customer', { status: 'delivered', stage: 'delivered' }],
  ['Delivered, handed to customer', { status: 'delivered', stage: 'delivered' }],
  ['Delivered,pod_upload', { status: 'delivered', stage: 'delivered' }],
  ['Delivered, proof of delivery uploaded', { status: 'delivered', stage: 'delivered' }],
  // Last-mile wording the feed relays without codes. DPD files its data
  // record before the parcel leaves China and its proof of delivery after the
  // delivery scan. The DHL Parcel Netherlands lines follow that carrier's codes.
  // A partner's order pre-advice is a data record too.
  ['Sender goods issue', { status: 'pending', stage: 'registered' }],
  ['Parcel data transmitted', { status: 'pending', stage: 'registered' }],
  ['In transit.', { status: 'in_transit', stage: 'in_transit' }],
  ['At parcel delivery centre.', { status: 'in_transit', stage: 'in_transit' }],
  ['Out for delivery.', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Shipping Label Created', { status: 'pending', stage: 'registered' }],
  // Royal Mail's notice that the sender has despatched the item, before Royal Mail has it, as Royal Mail's map reads it.
  ['Sender has despatched item', { status: 'pending', stage: 'registered' }],
  // Swiss Post's office of exchange after the hand-over: it takes the item in, has it back from customs and sends it on
  // inside the country.
  ['Item received at OE (OE)', { status: 'in_transit', stage: 'in_transit' }],
  ['Item accepted from customs office', { status: 'in_transit', stage: 'in_transit' }],
  ['Item has left OE for domestic channels (OE)', { status: 'in_transit', stage: 'in_transit' }],
  // Royal Mail's scan at each of its sites after the hand-over, relayed several times a day before the round: Royal Mail's
  // own map cannot place it among its movement scans.
  ['Item Received', { status: 'in_transit', stage: 'in_transit' }],
  // The same label in YunExpress's own words, before the carrier has the parcel.
  ['Shipper created a label, Carrier\'s has not received the package yet.', { status: 'pending', stage: 'registered' }],
  // The US partner's collection of the parcel for the last-mile carrier, its first scan after the label, as GOFO's and 4PX's maps read it.
  ['Picked up by Shipping Partner, Carrier\'s Awaiting Item', { status: 'in_transit', stage: 'accepted' }],
  // A last mile in the United States: its label before it has the parcel, then its facilities.
  ['Shipping label created - Carrier awaiting item', { status: 'pending', stage: 'registered' }],
  ['Arrived at Carrier facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed Carrier facility', { status: 'in_transit', stage: 'in_transit' }],
  // Its regional hub after that collection, as GOFO's map reads the same wording with its own name.
  ['Arrived at Carrier\'s Regional Hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed Carrier\'s Regional Hub', { status: 'in_transit', stage: 'in_transit' }],
  // USPS's scans at the shipping partner's facility before USPS has the parcel, copied without their "USPS Awaiting Item".
  ['Arrived Shipping Partner Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed Shipping Partner Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment not yet received or processed', { status: 'pending', stage: 'registered' }],
  ['Order information received. We\'re expecting your parcel to arrive with us.', { status: 'pending', stage: 'registered' }],
  ['We deliver your shipment at a DHL ServicePoint', { status: 'in_transit', stage: 'in_transit' }],
  ['Request by the recipient for delivery at DHL ServicePoint', { status: 'in_transit', stage: 'in_transit' }],
  ['Delivery instruction changed to delivery at DHL ServicePoint', { status: 'in_transit', stage: 'in_transit' }],
  ['New delivery attempt on the next delivery day', { status: 'in_transit', stage: 'in_transit' }],
  // USPS's round the weather put off, as USPS's own map reads it.
  ['Delivery Delay, Local Weather Issue', { status: 'in_transit', stage: 'in_transit' }],
  // The last mile's sorting centre after the hand-over, before its CityHub.
  ['Processed at the sorting center', { status: 'in_transit', stage: 'in_transit' }],
  // PostNL's, after the hand-over to it, as PostNL's own map reads it.
  ['The item is at the local sorting centre', { status: 'in_transit', stage: 'in_transit' }],
  ['The item is at the local delivery office', { status: 'in_transit', stage: 'in_transit' }],
  ['The item is out for delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Delivery planned at the CityHub', { status: 'in_transit', stage: 'in_transit' }],
  ['Delivery planned in the route of the courier', { status: 'in_transit', stage: 'in_transit' }],
  ['Entered into handheld device of the courier', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Handed over to the courier', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Your package is ready to be picked up.', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['Your shipment has been delivered to the postal operator of the country of destination and will be delivered in the coming days.', { status: 'in_transit', stage: 'in_transit' }],
  ['Parcel is handled', { status: 'in_transit', stage: 'in_transit' }],
  ['First parcel scan along Poste Italiane’s logistic network', { status: 'in_transit', stage: 'in_transit' }],
  ['In transit along Poste Italiane’s logistic network', { status: 'in_transit', stage: 'in_transit' }],
  ['TASK ASSIGNED', { status: 'in_transit', stage: 'in_transit' }],
  ['OUTBOUND SCANNED', { status: 'in_transit', stage: 'in_transit' }],
  ['ORDER EXCEPTION RELEASED', { status: 'in_transit', stage: 'in_transit' }],
  ['DELIVERING, WAIT FOR CONSIGNEE PICK UP', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // Its own hand-over to the airline in China, before the flight.
  ['Package handover to air transport', { status: 'in_transit', stage: 'in_transit' }],
  // Speedy's scans in English, as Speedy's map reads them: its arrival scan and its preparation for the next leg; the
  // round that failed with the parcel sent to an office for the recipient to collect, and that office holding it for them.
  ['Arrival scan', { status: 'in_transit', stage: 'in_transit' }],
  ['Preparing for transport', { status: 'in_transit', stage: 'in_transit' }],
  ['Unsuccessful delivery routed to office, self-collecting recipient', FAILED_ATTEMPT],
  ['Prepared for self-collecting by consignee', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // A courier partner's acceptance follows the scans of the network that
  // brought the parcel to it: a hand-over, not the parcel's acceptance.
  ['Package accepted at courier partner', { status: 'in_transit', stage: 'in_transit' }],
  // Its sorting at the same place, hours later.
  ['Package processed by courier partner', { status: 'in_transit', stage: 'in_transit' }],
  ['Item accepted', { status: 'in_transit', stage: 'in_transit' }],
  // Evri, the British last mile, taking the parcel in at its gateway.
  ['Accepted by Evri gateway', { status: 'in_transit', stage: 'in_transit' }],
  // DPD's first scan of the parcel YunExpress handed to it, at the second of DPD's own hand-over row.
  ['Parcel handed to DPD Pick-up (first scan)', { status: 'in_transit', stage: 'in_transit' }],
  // Its delivery depot, then its round, each at the second of DPD's own row.
  ['At delivery centre Inbound = in Transit', { status: 'in_transit', stage: 'in_transit' }],
  ['Out of delivery Out for delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // The same carrier's round, before its delivery to the letterbox.
  ['Item is out for delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // An American last-mile carrier's intake after the label it printed, then its facilities.
  ['Accepted at Carrier\'s Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at Carrier\'s Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed Carrier\'s Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Processing at Carrier\'s Facility', { status: 'in_transit', stage: 'in_transit' }],
  // That carrier's round in the United States: the parcel loaded on the van, then out for delivery.
  ['Loaded on Delivery Vehicle', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Out For Delivery Today', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // The same intake and facilities when the last-mile carrier is USPS, after the hand-over to it.
  ['Accepted at USPS Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at USPS Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed USPS Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at USPS Regional Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed USPS Regional Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Processing at USPS Facility', { status: 'in_transit', stage: 'in_transit' }],
  // Ecoscooting's last mile after the hand-over to it, read as its own codes are: the
  // delivery carrier's acceptance is a hand-over between carriers.
  ['Your shipment has arrived at sorting center', { status: 'in_transit', stage: 'in_transit' }],
  ['Your shipment has been processed at sorting center and ready for shipping', { status: 'in_transit', stage: 'in_transit' }],
  ['Your shipment has been accepted by delivery carrier', { status: 'in_transit', stage: 'in_transit' }],
  ['Your shipment is out for delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // CouriersPlease's lines on an Australian parcel: the hand-over to it, its round and a missed delivery.
  ['1 item has been In transit, Despatched to Carrier', { status: 'in_transit', stage: 'in_transit' }],
  ['Onboard for delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Unsuccessful delivery - failed delivery card left', FAILED_ATTEMPT],
  // J&T Express Australia's distribution centre and transit centre sending the parcel on after its pickup.
  ['The parcel arrives at the distribution center and is prepared for transport to the next destination.', { status: 'in_transit', stage: 'in_transit' }],
  ['The parcel is dispatched from the transit center to the next destination', { status: 'in_transit', stage: 'in_transit' }],
  // GLS keeps the parcel at its depot after the parcel box it was due in was full.
  ['The parcel is being stored in the GLS parcel center. It could not be delivered as the parcel box was occupied.', FAILED_ATTEMPT],
  // GLS's rows after the hand-over, in its English: its intake of a parcel YunExpress already carried, a hand-over
  // and not the parcel's acceptance, its depots, its delivery round, the parcel left at a ParcelShop for its
  // recipient to collect, and a missed delivery.
  ['The parcel was handed over to GLS.', { status: 'in_transit', stage: 'in_transit' }],
  ['The parcel has reached the parcel center.', { status: 'in_transit', stage: 'in_transit' }],
  ['The parcel is expected to be delivered during the day.', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['The parcel has been delivered at the ParcelShop (see ParcelShop information).', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // The ParcelShop's own scan of that drop, minutes later: after GLS's scans, never a sender's drop-off.
  ['The parcel has reached the ParcelShop.', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['The parcel could not be delivered as the consignee was absent.', FAILED_ATTEMPT],
  // DPD's terminal in the destination country taking the parcel from the line, minutes before YunExpress records its
  // hand-over, the second row with its first letters cut off: the parcel is on its way since China.
  ['Parcel was picked up in DPD terminal.', { status: 'in_transit', stage: 'in_transit' }],
  ['cel was accepted in terminal.', { status: 'in_transit', stage: 'in_transit' }],
  // Aramex's in Australia, after the import clearance and YunExpress's hand-over: its courier's collection from the
  // line, and the clearance done.
  ['Picked up from sender, Our courier has picked up your parcel from the sender. You will receive updates as your parcel moves through the delivery network.', { status: 'in_transit', stage: 'in_transit' }],
  ['Processed by customs, We have received your parcel and it has been processed successfully by customs.', { status: 'in_transit', stage: 'in_transit' }],
  // A British courier's rows in the night before each of its rounds, again after a round that did not deliver.
  ['Order received from the sender', { status: 'in_transit', stage: 'in_transit' }],
  ['Scheduled for delivery', { status: 'in_transit', stage: 'in_transit' }],
  // DPD's rows after the hand-over, in its English: the courier taking the parcel out of the terminal, then a parcel
  // locker or a Parcel shop taking it in and the courier's drop at that pickup point, where it waits for the recipient,
  // who collects it there later.
  ['Parcel was scanned by courier before going out of terminal for delivery to consignee.', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Parcel was inserted in Parcel locker or parcel was collected from courier by Parcel shop.', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['Parcel was delivered by courier to pickup point.', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['Parcel was picked up by consignee from Pickup point.', { status: 'delivered', stage: 'delivered' }],
  // DPD's drop at a pickup point in the Baltics, and the parcel waiting there, as DPD's own map reads them.
  ['Your parcel has been delivered to the retrieval point, it will soon be available for collection', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['Your parcel is available at the retrieval point', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // Held at DPD's depot to go on to the point its recipient chose.
  ['Your parcel will be delivered to a retrieval point according to your instructions', { status: 'in_transit', stage: 'in_transit' }],
  // GLS's data record before the hand-over, as GLS's own maps read it.
  ['The parcel data was entered into the GLS IT system; the parcel was not yet handed over to GLS.', { status: 'pending', stage: 'registered' }],
  // GOFO's line haul between its facilities, relayed without the next one.
  ['In Transit', { status: 'in_transit', stage: 'in_transit' }],
  ["Arrived at Carrier's Delivery Station", { status: 'in_transit', stage: 'in_transit' }],
  // A last-mile partner's receipt and its delivery station's scans, before its rounds.
  ['Received by Last Mile Delivery', { status: 'in_transit', stage: 'in_transit' }],
  ['Delivery station scan', { status: 'in_transit', stage: 'in_transit' }],
  // GOFO's round that found the business closed, with its request to contact the sender: a missed delivery, as GOFO's
  // map reads its code 206, another round after it.
  ['Delivery Exception, Business Closed. Please contact the sender.', FAILED_ATTEMPT],
  ['Delivery Exception, Business Closed.', FAILED_ATTEMPT],
  // The same code for an address its driver could not deliver to; the parcel then waits until someone adds details.
  ['Delivery Exception, Incorrect/Insufficient Address.', FAILED_ATTEMPT],
  ['Incorrect/Insufficient Address, Additional Details Required for Delivery.', { status: 'exception', stage: 'exception' }],
  // The address put right moves the parcel on, as GOFO's map reads its code 225.
  ['Address Corrected', { status: 'in_transit', stage: 'in_transit' }],
  ['Address Corrected.', { status: 'in_transit', stage: 'in_transit' }],
  // GOFO's return: started at the station, booked there, then under way. YunExpress's processing centre in the
  // destination country takes the parcel back for the sender.
  ['Return Initiated', { status: 'exception', stage: 'exception' }],
  ['Return to Sender Processed', { status: 'exception', stage: 'exception' }],
  ['In Transit, Return in Progress', { status: 'exception', stage: 'exception' }],
  ['Returned shipment has been received by processing center', { status: 'exception', stage: 'returned' }],
  ["Votre colis est en transit sur nos plateformes logistiques.", { status: 'in_transit', stage: 'in_transit' }],
  ["Votre Colissimo est en transit sur nos plateformes logistiques.", { status: 'in_transit', stage: 'in_transit' }],
  // Colissimo's sort into the round at its delivery site, as La Poste reads its code MD1.
  ["Votre colis est sur son site de distribution. Nous le préparons pour le mettre en livraison.", { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ["Arrived at Pickup Facility", { status: 'in_transit', stage: 'in_transit' }],
  // Aramex's rows in Australia, relayed in capitals for a parcel it collects from the sender there and delivers: its
  // manifest, its notice before its courier has the parcel, the courier's pickup, its depot sending the parcel on and
  // its local courier's round.
  ['Shipping information received', { status: 'pending', stage: 'registered' }],
  ['The sender is now completing the final steps to prepare your parcel for pick-up. We’ll send another update when the parcel is in the hands of an carrier courier', { status: 'pending', stage: 'registered' }],
  ['Our courier has picked up your parcel from the sender. You will receive updates as your parcel moves through the delivery network.', { status: 'in_transit', stage: 'accepted' }],
  ['Your parcel has left our facility and is on its way to the next destination.', { status: 'in_transit', stage: 'in_transit' }],
  // Its courier with the parcel on board, as Aramex's own map reads "onboard": the round.
  ['Your parcel is onboard with your local courier and will be delivered to you within the next 24 hours.', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // CTT Express's rows, relayed for a parcel it delivers: its international leg, its transit branch, the destination
  // branch and its round.
  ['En Transito Internacional', { status: 'in_transit', stage: 'in_transit' }],
  // Its provisional receipt, hours after the hand-over to it: the parcel on the way, not its acceptance.
  ['Recepción provisional', { status: 'in_transit', stage: 'in_transit' }],
  ['Delegación de tránsito', { status: 'in_transit', stage: 'in_transit' }],
  ['Delegación destino', { status: 'in_transit', stage: 'in_transit' }],
  ['En reparto', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // A last mile's attempt that did not deliver, followed by its next round and the delivery.
  ['Delivery attempted, not delivered', { status: 'exception', stage: 'failed_attempt' }],
  // CityMail's arrival at its terminal, relayed for a parcel it delivers in Sweden.
  ['Paket har ankommit till vår terminal', { status: 'in_transit', stage: 'in_transit' }],
  // China Post's scans in Chinese after YunExpress hands a parcel to it: its receipt is that
  // hand-over, and a presentation to export or import customs holds the parcel there until its release,
  // which puts it back in transit.
  ['中国邮政已收取邮件', { status: 'in_transit', stage: 'in_transit' }],
  ['送交出口海关', { status: 'in_transit', stage: 'customs' }],
  ['出口海关/放行', { status: 'in_transit', stage: 'in_transit' }],
  ['已交承运商运输', { status: 'in_transit', stage: 'in_transit' }],
  ['航空公司接收', { status: 'in_transit', stage: 'in_transit' }],
  ['航空公司启运', { status: 'in_transit', stage: 'in_transit' }],
  ['飞机进港', { status: 'in_transit', stage: 'in_transit' }],
  ['到达寄达地', { status: 'in_transit', stage: 'in_transit' }],
  ['到达寄达地处理中心', { status: 'in_transit', stage: 'in_transit' }],
  ['送交境外进口海关', { status: 'in_transit', stage: 'customs' }],
  ['寄达地海关允许进口', { status: 'in_transit', stage: 'in_transit' }],
  // Intelcom's scans in Canada, relayed with its ":Normal Status" after the wording, which the map reads without: its
  // receipt from the line, its terminal, its truck for the round and the delivery, as Stallion relays them.
  ['Received from Prior Carrier', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at Terminal Location', { status: 'in_transit', stage: 'in_transit' }],
  ['Loaded on Truck', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Completed Unloading at Delivery Location', { status: 'delivered', stage: 'delivered' }],
  // Its loading that found the parcel sorted to the wrong route, its status after the colon: no round, and the parcel
  // reaches a terminal again hours later.
  ['Loading:Mis - sort', { status: 'in_transit', stage: 'in_transit' }],
  // Canada Post's scans and the postal feed's rows before them, relayed in capitals for a parcel it delivers: the
  // flight legs, the presentation to Canada's customs and its inspection, the release that hands the item to Canada
  // Post, and Canada Post's own processing, transit, departures and arrivals. A release is past customs.
  ['Uplifted from transshipment hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at destination airport', { status: 'in_transit', stage: 'in_transit' }],
  ['Collected from airport terminal', { status: 'in_transit', stage: 'in_transit' }],
  ['Item has been presented to Canada Border Services Agency for customs review.', { status: 'in_transit', stage: 'customs' }],
  ['Detained by local customs for inspection', { status: 'in_transit', stage: 'customs' }],
  ['Item was released by customs and is now with Canada Post for processing', { status: 'in_transit', stage: 'in_transit' }],
  ['Post customs examination - goods released', { status: 'in_transit', stage: 'in_transit' }],
  ['Item processed', { status: 'in_transit', stage: 'in_transit' }],
  ['Item in transit', { status: 'in_transit', stage: 'in_transit' }],
  ['Item departed', { status: 'in_transit', stage: 'in_transit' }],
  ['Item arrived', { status: 'in_transit', stage: 'in_transit' }],
  ['Item available for pickup at Post Office', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // The ocean line's vessel leaving the port of origin and reaching the port of destination.
  ['Ocean: Departure from port of origin', { status: 'in_transit', stage: 'in_transit' }],
  ['Ocean: Arrival at port of destination', { status: 'in_transit', stage: 'in_transit' }],
  // A partner line's collection at the shipper's warehouse and its hub's sort.
  ["Pick up at shipper's warehouse", { status: 'in_transit', stage: 'accepted' }],
  ['Package processed in operation hub', { status: 'in_transit', stage: 'in_transit' }],
  // DPD's missed round, the parcel back at its depot after it, and the return it starts.
  ['Unfortunately we have not been able to deliver your parcel.', FAILED_ATTEMPT],
  ['Back at parcel delivery centre after an unsuccessful delivery attempt.', FAILED_ATTEMPT],
  ['Shipment has been returned to sender.', { status: 'exception', stage: 'exception' }],
  // The shipper's receipt of a parcel sent back from the origin facility, the day after its return, in the feed's
  // own spelling.
  ['Returned parcel has been recieved by shipper', { status: 'exception', stage: 'returned' }],
  // Canada's import release in Canada Post's feed, after the line's hand-over to it.
  ['CLEARED CUSTOMS', { status: 'in_transit', stage: 'in_transit' }],
  // A Japanese last mile's collection of the parcel from the line, before its round.
  ['集荷', { status: 'in_transit', stage: 'in_transit' }],
  // Its move between centers after that collection.
  ['輸送中', { status: 'in_transit', stage: 'in_transit' }],
  // Its round to the recipient.
  ['配達中', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // GOFO's steps in the Netherlands, in English beside its Dutch rows: its regional hub, the delivery region and the
  // courier's round.
  ['Arrived at the regional hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed from the regional hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived in your region', { status: 'in_transit', stage: 'in_transit' }],
  ['Out for delivery with the courier', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // J&T Germany's German rows, at the minutes of its English ones: its pickup of the parcel handed to it, which follows
  // the scans that brought the parcel there as J&T Express Australia's does, its transit center's arrival and departure,
  // and the van's loading that its English calls "Your package has been loaded and is on its way to you".
  ['Die Sendung wurde erfolgreich abgeholt und wird derzeit für den Transport vorbereitet', { status: 'in_transit', stage: 'in_transit' }],
  ['Die Sendung ist im Umschlagzentrum eingetroffen und wird für den Weitertransport zur nächsten Station vorbereitet', { status: 'in_transit', stage: 'in_transit' }],
  ['Die Sendung wird vom Umschlagzentrum an den nächsten Bestimmungsort versandt', { status: 'in_transit', stage: 'in_transit' }],
  ['Die Sendung ist verladen und wird Ihnen in Kürze zugestellt', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // A destination post's mail centres: the outward and inward centres' automated acceptance, and the indoor sort that
  // readies the parcel for its round, which has not left yet.
  ['Outward Mail Centre Automation Acceptance', { status: 'in_transit', stage: 'in_transit' }],
  ['Inward MC - Automation Acceptance', { status: 'in_transit', stage: 'in_transit' }],
  ['Indoor Sorting - Ready For Delivery', { status: 'in_transit', stage: 'in_transit' }],
  // The round that could not attempt the delivery that day, after the destination post's "Due for delivery today": a
  // missed delivery, as that post's own map reads the scan.
  ['Delivery Not Attempted', FAILED_ATTEMPT],
  // J&T Express Mexico's rows, by their key with the towns, sites and courier as ellipses (jtMexicoKey): its courier
  // collecting the parcel from YunExpress's hand-over point after the scans that brought it there, and its sites.
  ['【…】【…】¡Recolección exitosa!. El mensajero de J&T asignado … recolectó tu envío.', { status: 'in_transit', stage: 'in_transit' }],
  ['【…】Tu envío ha salido de【…】con destino a【…】', { status: 'in_transit', stage: 'in_transit' }],
  ['【…】Tu envío ha llegado a【…】', { status: 'in_transit', stage: 'in_transit' }],
  // Its courier on the way to the recipient's home, the courier and what follows the sentence read as ellipses; its
  // delivery, the person who took the parcel read as one.
  ['【…】【…】El mensajero de J&T Express … está en camino a tu domicilio.', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['【…】¡Envío entregado! La persona que recibió el envío【…】', { status: 'delivered', stage: 'delivered' }],
  ['【…】【…】¡Envío entregado! La persona que recibió el envío【…】', { status: 'delivered', stage: 'delivered' }],
  // Evri's rows in the United Kingdom after YunExpress's hand-over: its record of the parcel's data, a partner's
  // pre-advice like DPD's; its collection, also worded with "Carrier" for its name; its depot; the van on its way;
  // the courier who has the parcel before the round, or does not have it yet (below); and a round that found the
  // business closed.
  ['We have received the details for this parcel and expect it to reach the Carrier network shortly', { status: 'pending', stage: 'registered' }],
  ['Collected by Evri', { status: 'in_transit', stage: 'in_transit' }],
  ['Collected by Carrier', { status: 'in_transit', stage: 'in_transit' }],
  ['Parcel processed at the depot', { status: 'in_transit', stage: 'in_transit' }],
  ['This parcel is on its way to the courier', { status: 'in_transit', stage: 'in_transit' }],
  // Evri's courier holding the parcel on the day of the round, as Evri's own tracker files it.
  ['The item has been received by the courier and will be out for delivery soon.', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Not Delivered - Business Closed', FAILED_ATTEMPT],
  // USPS's status between its facilities.
  ['In Transit, Arriving On Time', { status: 'in_transit', stage: 'in_transit' }],
  // Budbee's status tokens in Finland, relayed as they are and as results show them: its terminal's sort, then the parcel put in a locker for the
  // recipient to collect, not delivered yet, as Budbee's webhook documentation reads them.
  ['SORTED_AT_TERMINAL', { status: 'in_transit', stage: 'in_transit' }],
  ['Sorted at the terminal', { status: 'in_transit', stage: 'in_transit' }],
  ['DELIVERED_TO_LOCKER', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['Delivered to the parcel locker', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // A destination post's rows in its English: the item sorted on to its delivery base before the round, as Austrian
  // Post's relayed rows show, and a round that found no one, after which the recipient is notified.
  ['Item distributed', { status: 'in_transit', stage: 'in_transit' }],
  ['Consignee not available at time of delivery - notified', FAILED_ATTEMPT],
  // An American partner's rows: its label, with the parcel at the sender's for its pickup, not at a point for the
  // recipient; the pickup; and its facilities.
  ['Package has been created and is ready for pickup at the shippers location. This is a pre-transit status event code.', { status: 'pending', stage: 'registered' }],
  ['Package has been picked up by the service provider.', { status: 'in_transit', stage: 'accepted' }],
  ['Package is in transit and has been received at a carrier location.', { status: 'in_transit', stage: 'in_transit' }],
  ['Package has departed from a particular location in carrier network.', { status: 'in_transit', stage: 'in_transit' }],
  // Customs: the export inspection, a parcel released to go back, whose return starts, and Aramex's row for a clearance done.
  ['Customs inspection - Export', { status: 'in_transit', stage: 'customs' }],
  ['Release to be returned', { status: 'exception', stage: 'exception' }],
  // The airline's notice of arrival, between the landing and the start of the import customs.
  ['NOA received', { status: 'in_transit', stage: 'in_transit' }],
  // Its facilities before the round, PostNord's as its own map reads them, and a round put off for want of couriers.
  ['Arrived at Carrier Regional Hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrivé au hub régional du transporteur', { status: 'in_transit', stage: 'in_transit' }],
  ['The shipment item is under transportation.', { status: 'in_transit', stage: 'in_transit' }],
  ['Your item is being processed at our sorting center.', { status: 'in_transit', stage: 'in_transit' }],
  ['ARRIVE TRANSITHUB', { status: 'in_transit', stage: 'in_transit' }],
  ['ORDER SORTED', { status: 'in_transit', stage: 'in_transit' }],
  ['Your parcel is in our care, Your parcel has arrived at our Aramex depot.', { status: 'in_transit', stage: 'in_transit' }],
  ['In transit, Your parcel has left our facility and is on its way to the next destination.', { status: 'in_transit', stage: 'in_transit' }],
  ['<DA Lack of capacity>', { status: 'in_transit', stage: 'in_transit' }],
  // The round in three partners' words, and a delivery that hit a problem it does not name.
  ['Due to be delivered today', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Out for delivery with our courier', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Onboard for delivery, Your parcel is onboard with your local courier and will be delivered to you within the next 24 hours.', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['DELIVERY EXCEPTION', { status: 'exception', stage: 'exception' }],
  // Aramex New Zealand's longer copies of its own rows, beside its "Cleared by customs", "Arrived in destination country",
  // "Onboard for delivery" and "Delivered": the release, its intake after the flight, which is not the parcel's
  // acceptance, the round and the delivery.
  ['Your parcel has cleared customs.', { status: 'in_transit', stage: 'in_transit' }],
  ['International inbound accepted', { status: 'in_transit', stage: 'in_transit' }],
  ['On Board - The parcel is on board the courier vehicle', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // Its hand-over to the rural partner, then that partner's round, as its own map reads their codes RUR and RUO.
  ['Your parcel has been processed into the rural network for final mile delivery which may take an additional 2 to 3 business days.', { status: 'in_transit', stage: 'in_transit' }],
  ['Your parcel is now onboard with our rural contractor', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['We have delivered your item and left in your letterbox, please contact your local Regional Franchisee for any enquiries', { status: 'delivered', stage: 'delivered' }],
  ['We have delivered your item and left at your front door, please contact your local Regional Franchisee for any enquiries', { status: 'delivered', stage: 'delivered' }],
  // Australia Post's rows on a parcel handed to it.
  ['Received by Australia Post for transportation to processing facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Item processed at sorting facility', { status: 'in_transit', stage: 'in_transit' }],
  // The last mile in Chile: the waybill scanned at the airport's hub, the import clearance done, the waybill loaded on
  // the lorry to a distribution centre, which is not the round.
  ['Guía escaneada en HUB aeropuerto', { status: 'in_transit', stage: 'in_transit' }],
  ['Customs clearance completed', { status: 'in_transit', stage: 'in_transit' }],
  ['Guía cargada en el camión en camino a centro de distribución', { status: 'in_transit', stage: 'in_transit' }],
  // Express One Hungary's hub, depot and round, then the pickup shop the recipient chose on the page of the delivery
  // notice: the round takes the parcel there, the shop takes it from the driver, and the recipient collects it.
  ['Hub inbound', { status: 'in_transit', stage: 'in_transit' }],
  ['Hub outbound', { status: 'in_transit', stage: 'in_transit' }],
  ['Delivery depot inbound', { status: 'in_transit', stage: 'in_transit' }],
  ['Delivery tour scan', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Shipment rerouted to pick up point/parcel locker for the given day via FlexDel surface', { status: 'in_transit', stage: 'in_transit' }],
  // Its depot has more parcels than its rounds take: the parcel waits there for a later one, and no courier tried.
  ['Delivery depot capacity issue', { status: 'in_transit', stage: 'in_transit' }],
  ['EXOshop took from the driver', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['Handover to EXOshop', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // DPD Hungary's scans under DPD's own names for them, after YunExpress has handed the parcel over: DPD's pickup from the
  // line, which is not the parcel's acceptance, its hub and its depot. A round that did not deliver brings the parcel back
  // ("Driver's return"), and the depot stores it, notes an irregular arrival or puts it back in the flow ("System
  // return", which is no return to the sender) until the next round, which may leave it at a pickup shop.
  ['Pick-up', { status: 'in_transit', stage: 'in_transit' }],
  ['HUB scan', { status: 'in_transit', stage: 'in_transit' }],
  ['Inbound', { status: 'in_transit', stage: 'in_transit' }],
  ['Inbound exception', { status: 'in_transit', stage: 'in_transit' }],
  ['Warehouse', { status: 'in_transit', stage: 'in_transit' }],
  ['System return', { status: 'in_transit', stage: 'in_transit' }],
  ['Driver’s return', { status: 'in_transit', stage: 'in_transit' }],
  ['Not delivered', FAILED_ATTEMPT],
  ['Delivered by driver to DPD ParcelShop', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // Royal Mail's scans at its distribution centre on the outward leg and at its inward mail centre, by hand.
  ['Outward RDC - Handheld Acceptance', { status: 'in_transit', stage: 'in_transit' }],
  ['Inward MC - Handheld Acceptance', { status: 'in_transit', stage: 'in_transit' }],
  ['Outward MC - Handheld Acceptance', { status: 'in_transit', stage: 'in_transit' }],
  // Sagawa Express's rows in Japan: its driver found nobody in, the parcel brought back to the office and kept there, and
  // the recipient's request for another delivery, which the next round follows.
  ['ご不在', FAILED_ATTEMPT],
  ['持戻り', FAILED_ATTEMPT],
  ['保管中', { status: 'in_transit', stage: 'in_transit' }],
  ['再配達受付', { status: 'in_transit', stage: 'in_transit' }],
  // A last mile's terminals in Sweden, then its truck handing the parcel to the agent the recipient collects it from, which
  // has it ready minutes later. That hand-over's label covers a customs terminal too: no clearance, which was done days before.
  ['Collected', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed', { status: 'in_transit', stage: 'in_transit' }],
  ['Delivered, To Customs Terminal/Final Delivery', { status: 'in_transit', stage: 'in_transit' }],
  ['Ready for pick up', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // Posten's terminal in Norway, before the round to the mailbox.
  ['The parcel has arrived at the terminal and is soon on its way to your mailbox. The next update will be when it is delivered.', { status: 'in_transit', stage: 'in_transit' }],
  // Czech Post's parcel kept at the post office after a round that found nobody in, with its code 82.
  ['82 - Uložena - adresát nezastižen', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // Its delivery, with its code 91.
  ['91 - Doručena', { status: 'delivered', stage: 'delivered' }],
];

/**
 * Partner lines that carry a place or a reason after fixed words, by their
 * `normalizeStatusWording` form: GOFO's missed delivery with its type,
 * Ecoscooting's with its reason in brackets, and CouriersPlease's acceptance
 * at a town's depot, its transfer to a depot after it left a card and its
 * transfer to the depot's collection run, J&T Express Australia's pickup
 * and its delivery round, and a last mile's hub sorting the parcel to the depot it names.
 */
const PATTERNS: ReadonlyArray<readonly [RegExp, ClassifiedStatus]> = [
  // Aramex New Zealand's line haul between two of its depots, named by town or code, and its delivery with the courier's depot.
  [/^your parcel is currently in transit between our \S[^.]{0,60} and \S[^.]{0,60} depots\.?$/, { status: 'in_transit', stage: 'in_transit' }],
  [/^your parcel has been delivered by your local courier driver based at \S[^.]{0,60} depot\. any questions\? please contact us\.?$/, { status: 'delivered', stage: 'delivered' }],
  // In transit with a count or a partner's reference in brackets, such as four letters and fourteen digits.
  [/^in transit \([a-z0-9-]{1,24}\)$/, { status: 'in_transit', stage: 'in_transit' }],
  // A partner's line naming where the parcel goes next, such as the last-mile carrier it is handed to.
  [/^in transit to [^\d,:;()]{1,60}$/, { status: 'in_transit', stage: 'in_transit' }],
  [/^delivery failed, type: ?recipient absent or delivery location inaccessible\b/, FAILED_ATTEMPT],
  // GOFO's failed round of any type followed by its promise of another delivery, beside its Italian row with code 206:
  // "Delivery failed, type: Force majeure. We will arrange another delivery as soon as possible, …".
  [/^delivery failed, type: ?[^.]{1,80}\. we will arrange another delivery\b/, FAILED_ATTEMPT],
  // Its round that failed on the recipient's contact details, with its request to correct them from an e-mail it sent.
  [/^delivery failed, type: ?incorrect contact information\. please check the email from gofo\b/, FAILED_ATTEMPT],
  [/^your shipment delivery attempt failed(?: \[[^\]]{1,200}\])?$/, FAILED_ATTEMPT],
  // USPS's round that left the parcel's notice instead of the parcel, with its reason in brackets, as USPS's own map reads it:
  // "Notice Left (Receptacle Full/Item Oversized)".
  [/^notice left \([^()]{1,80}\)$/, FAILED_ATTEMPT],
  [/^your item has been accepted in \S.* depot$/, { status: 'in_transit', stage: 'in_transit' }],
  // A last mile's hub receiving the parcel for the depot that delivers it, named in the wording.
  [/^we['’]ve received this parcel at the hub and will be sorted to the [^.]{1,60} delivery depot\.?$/, { status: 'in_transit', stage: 'in_transit' }],
  // Evri's van reached its courier without the parcel, which the courier gets within a day: no round yet.
  [/^the courier hasn['’]t received this parcel, please allow 24hrs for the courier to receive it\.?$/, { status: 'in_transit', stage: 'in_transit' }],
  // DHL Paket's parcel in the destination country, with the delivery organisation's tracker after it.
  [/^the shipment has arrived in the destination country\/destination area\.(?: \(homepage \/ online shipment tracking: [^()]*\))?$/,
    { status: 'in_transit', stage: 'in_transit' }],
  // A British last mile's national hub, named in brackets, between the hand-over and its trailer to the depot.
  [/^at national hub \([^()]{1,60}\)$/, { status: 'in_transit', stage: 'in_transit' }],
  [/^\d+ items? (?:has|have) been transferred to \S.* card left$/, FAILED_ATTEMPT],
  [/^\d+ items? (?:has|have) been transferred to run \S+ depot collection$/, { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // J&T Express Australia's pickup, with its customer service line or without: like a courier partner's
  // acceptance, it follows the scans that brought the parcel to it, a hand-over.
  [/^the parcel has been successfully picked up and is being prepared for transportation\.?(?: ?customer service: ?\d[\d -]*\d)?$/, { status: 'in_transit', stage: 'in_transit' }],
  // Its delivery round, with the customer service sentence it can end with.
  [/^your parcel is out for delivery\.?(?: if you have any questions, please call customer service: ?\d[\d -]*\d, thank you for your patience\.?)?$/, { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // USPS's round with the hours it expects to deliver in.
  [/^out for delivery, expected delivery (?:by|between \d{1,2}:\d{2} ?[ap]m and) \d{1,2}:\d{2} ?[ap]m$/, { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // Import customs abroad holding the item for inspection, with what it waits for in brackets.
  [/^境外进口海关留存待验(?:[（(][^（）()]{1,60}[）)])?$/, { status: 'in_transit', stage: 'customs' }],
  // The order's data received while the line waits for the parcel, naming itself or the sender: "Shipment information
  // received，… is waiting for shipment".
  [/^shipment information received ?[，,] ?[a-z][a-z' -]{0,30} is waiting for shipment\.?$/, { status: 'pending', stage: 'registered' }],
  // The departure from a processing centre abroad, its country in 【】.
  [/^离开【[^【】]+】处理中心$/, { status: 'in_transit', stage: 'in_transit' }],
  // A partner's sort facility on the way to the origin's airport, named after the wording: "Departed Facility in SHENZHEN",
  // "Arrived at Sort Facility HONG KONG INTERNATIONAL AIRPORT".
  [/^(?:departed facility in|arrived at sort facility) [^\d,:;()…]{2,60}$/, { status: 'in_transit', stage: 'in_transit' }],
  // A last mile's operation hub sending the parcel on, with the last mile's own number in brackets.
  [/^package left operation hub(?: \(lastmile tracking number [^\s()]{4,40} ?\))?$/, { status: 'in_transit', stage: 'in_transit' }],
];

// China Post's arrival at an office or departure from one names the office in 【】 right after
// the verb: "邮件到达【office】", "邮件离开【office】，正在发往下一站".
const OFFICE_SCAN = /^(邮件(?:到达|离开))【([^【】]+)】(?=$|，)/;

/**
 * A China Post arrival or departure with its office taken out of the wording,
 * as the scan's place: "邮件离开，正在发往下一站" at the office. Other
 * wording, and an office the feed left empty, give undefined.
 */
export function chinaPostOffice(wording: string): { wording: string; office: string } | undefined {
  const match = OFFICE_SCAN.exec(wording.trim());
  const office = match?.[2]!.trim();
  return match && office ? { wording: `${match[1]}${wording.trim().slice(match[0].length)}`, office } : undefined;
}

/**
 * The English China Post's adapter shows for one of its scans relayed in
 * Chinese, read with the office an arrival or a departure names, or with the
 * place that office became. A partner's line, with kana or hangul, and wording
 * China Post's labels do not know give undefined.
 */
export function chinaPostRelayEnglish(wording: string, place = ''): string | undefined {
  const text = wording.trim();
  if (!/\p{Script=Han}/u.test(text) || /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) return undefined;
  return chinaPostEnglish(text.replace(/^(邮件(?:到达|离开))(?=$|，)/u, `$1【${place.trim()}】`));
}

// A partner's line can carry its tracking page's markup, such as a link holding the parcel's
// number around "CARD LEFT". The scan keeps the link's text, never the tag or its address.
const MARKUP = /<\/?(?:a|b|i|u|em|strong|span|font|br|p|div)\b[^<>]{0,1000}>/gi;

/** A partner's line without its tracking page's markup. */
export function withoutMarkup(text: string): string {
  return text.replace(MARKUP, ' ');
}

/** A partner's line haul without the parcel's number after it, GOFO's "In Transit (GFFR00000000000000)" or CTT Express's. */
export function withoutParcelNumber(text: string): string {
  return text.replace(/^(in transit) \((?=[A-Z]*\d{8})[A-Z\d]{10,40}\)$/i, '$1');
}

/**
 * A place with each part given once in a row: a partner's place can give the
 * town twice ("Example, Example, ES"). A country after a town of its name
 * ("Mexico, Mexico") stays.
 */
export function withoutRepeatedParts(location: string): string {
  const parts = location.split(',').map((part) => part.trim());
  const repeated = (part: string, at: number) => part !== '' && part.toLowerCase() === parts[at - 1]?.toLowerCase()
    && !(at === parts.length - 1 && countryCode(part));
  return parts.some(repeated) ? parts.filter((part, at) => !repeated(part, at)).join(', ') : location;
}

// A relayed notice about the parcel rather than a scan of it names no stage,
// so the parcel keeps the one it had: a reminder to collect it that failed to
// send, USPS's reminder to book a redelivery, a US last mile's note of the day
// it delivers on, without a place, DPD's proof of the scan before it, a delivery
// or an attempt that failed, a delivery option or locker the recipient changed,
// the recipient's delivery instructions, and a row that says only that the
// status was updated.
const NOTICES = new Map(([
  ['REMINDER EMAIL SENT FAILED', 'A reminder that failed to send, not a movement: the parcel keeps the stage it had.'],
  ['Reminder to Schedule Redelivery of your item', "USPS's reminder to book a redelivery, sent days after its notice of a missed delivery: not a movement, so the parcel keeps the stage it had."],
  ['Scheduled delivery date', 'A note of the delivery day, not a movement: the parcel keeps the stage it had.'],
  ['Expected delivery date updated', "Canada Post's note of a new delivery day, not a movement: the parcel keeps the stage it had."],
  ['Consignee e-mail address changed, Flex Del', "Express One Hungary's note of the recipient's new e-mail address, not a movement: the parcel keeps the stage it had."],
  ['Consignee phone number changed, Flexdel', "Express One Hungary's note of the recipient's new phone number, not a movement: the parcel keeps the stage it had."],
  ['POD available', "DPD's proof of the scan before it, a delivery or a failed attempt: the parcel keeps the stage it had."],
  ['The recipient has selected a retail outlet as the new delivery address.', "DHL Paket's record of the recipient's choice of an outlet, not a movement: the parcel keeps the stage it had."],
  ['Status updated', "A relayed row that names no step, beside the last mile's label and the sea leg: not a movement, so the parcel keeps the stage it had."],
  ['ETA of delivery', "Evri's delivery estimate after its courier has the parcel, not a movement: the parcel keeps the stage it had."],
  ['Safe place - Back door request',
    "Evri's record of where the recipient asks to have the parcel left, after a round that did not deliver: not a movement, so the parcel keeps the stage it had."],
  ['LOCKER_CHANGED', "Posti's record of the parcel locker the recipient chose, between its terminal's sorts: not a movement, so the parcel keeps the stage it had."],
  ['Parcel locker changed', "The same record in the words results show for it: not a movement, so the parcel keeps the stage it had."],
  ['Delivery instructions are provided by the recipient.',
    "The Norwegian last mile's record of the recipient's delivery instructions, written while the parcel is still in China: not a movement, so the parcel keeps the stage it had."],
  ['The changed delivery option has been saved in the GLS system and will be implemented as requested.',
    "GLS's record of the recipient's new delivery option, a minute after its depot's scan: not a movement, so the parcel keeps the stage it had."],
  // The destination's partner recording the parcel, relayed with its place at the destination airport while the parcel
  // is still in China, before the origin facility's first scan.
  ['Processed', "The destination partner's record of the parcel, written while the parcel is still in China: not a movement, so the parcel keeps the stage it had."],
  ['Grouped at partner facility', "The destination partner's grouping of the parcel's record, written while the parcel is still in China: not a movement, so the parcel keeps the stage it had."],
] as const).map(([wording, note]) => [normalizeStatusWording(wording), note] as const));

// DPD's e-mail to the recipient with the round's day and window, sent once the parcel is out.
const DPD_WINDOW = /^we informed you via email that your parcel will be delivered on [^.]{5,40} between \d{1,2}:\d{2} [ap]m and \d{1,2}:\d{2} [ap]m\.?$/;
const noticeNote = (wording: string): string | undefined => NOTICES.get(wording)
  ?? (DPD_WINDOW.test(wording) ? "DPD's e-mail to the recipient with the day and the window of the round: not a movement, so the parcel keeps the stage it had." : undefined);

const IMPORT_CLEARED = new Set(['Clearance processing completed - Import', 'Customs released - Import'].map(normalizeStatusWording));
const BROKER_WAREHOUSE = normalizeStatusWording('Arrived at the warehouse of Customs Broker');

/**
 * Import clearance can complete before the parcel reaches the customs broker's warehouse: arriving
 * there then is the broker taking the parcel to hand it on, not a new clearance. Such an arrival,
 * the scans given newest first, keeps the stage of the scan before it, with no source of its own.
 */
export function keepBrokerAfterClearance(events: readonly CarrierEvent[]): void {
  let cleared = false;
  let before: CarrierEvent | undefined;
  for (const event of [...events].reverse()) {
    const wording = normalizeStatusWording(event.description ?? '');
    if (cleared && before?.stage && wording === BROKER_WAREHOUSE) Object.assign(event, { stage: before.stage, stage_source: 'none' });
    if (IMPORT_CLEARED.has(wording)) cleared = true;
    if (event.stage) before = event;
  }
}

// DPD's data records, relayed with the depot that will receive the parcel while it is still in China, and the
// destination partner's, with its facility at the destination airport: no place it has been.
const DATA_RECORDS = new Set(['Sender goods issue', 'Parcel data transmitted', 'Processed', 'Grouped at partner facility']
  .map(normalizeStatusWording));

/** Whether the wording is a last-mile carrier's data record, whose place the parcel has not reached. */
export function isYunExpressDataRecord(description: string): boolean {
  return DATA_RECORDS.has(normalizeStatusWording(description));
}

// Who holds the parcel, which DPD in Estonia writes where its place belongs.
const PARTNER_STATE = /^(?:in terminal|at the courier|in pickup point|delivered at the consignee)$/i;

/** Whether a relayed row's place is DPD's word for who holds the parcel, and no place. */
export const isPartnerState = (location: string): boolean => PARTNER_STATE.test(location.replace(/\s+/g, ' ').trim());

const DHL_PRE_ADVICE = normalizeStatusWording('Shipment in transit to DHL');

/**
 * Whether the wording is YunExpress's notice that DHL has the parcel's data. It comes before the
 * export clearance and the flight out, while the parcel is still in China, and names the
 * destination country as its place, on that country's clock.
 */
export function isYunExpressDhlPreAdvice(description: string): boolean {
  return normalizeStatusWording(description) === DHL_PRE_ADVICE;
}

const WAREHOUSE_PICKUP = normalizeStatusWording("Pick up at shipper's warehouse");

/** Whether the wording is the line's pickup at the sender's warehouse in China, which names the destination country as its place. */
export function isYunExpressWarehousePickup(description: string): boolean {
  return normalizeStatusWording(description) === WAREHOUSE_PICKUP;
}

/** Whether the wording is a relayed notice the map gives no stage on purpose. */
export function isYunExpressNotice(description: string): boolean {
  return noticeNote(normalizeStatusWording(description)) !== undefined;
}

/** Yuntrack's scan wording, compared without case or repeated spaces. */
const WORDING = new Map(ENTRIES.map(([text, status]) => [normalizeStatusWording(text), status]));
// China Post's offices and flights, named in 【】, read as China Post's relayed scans; iMile's
// scans, its centre in 【】 before the sentence ("【Example center】Received."), as iMile's.
const worded = (wording: string): ClassifiedStatus | undefined => {
  const relayed = chinaPostRelayedStage(wording);
  const imile = relayed ? undefined : imileRelayedStage(wording);
  return WORDING.get(wording) ?? WORDING.get(jtMexicoKey(wording)) ?? PATTERNS.find(([pattern]) => pattern.test(wording))?.[1]
    ?? (relayed ? { status: 'in_transit', stage: relayed } : undefined)
    ?? (imile ? { status: languageStageStatus(imile), stage: imile } : undefined);
};

// China Post's relayed scans show in English, which stages as their Chinese.
const RELAYED = new Map(statuses.entries.flatMap(({ wording }) => {
  const english = wording ? chinaPostRelayEnglish(wording) : undefined;
  const status = english && wording ? worded(normalizeStatusWording(wording)) : undefined;
  return english && status ? [[normalizeStatusWording(english), status] as const] : [];
}));

// The page labels these latest-event codes Processing and Transit. They give
// the parcel's status when its newest wording is new, never a scan's stage.
const CODE_STATUS = new Map<unknown, CarrierStatus>([[10, 'pending'], [20, 'in_transit'], [30, 'in_transit']]);

export function yunExpressStatus(description: string, code?: unknown): ClassifiedStatus | undefined {
  // The latest event's explicit delivered code also covers partner wording
  // containing variable delivery notes. It is never inherited by older scans.
  if (code === 50) return { status: 'delivered', stage: 'delivered' };
  const wording = normalizeStatusWording(description).replace(INTELCOM_STATUS, '');
  return worded(wording) ?? RELAYED.get(wording);
}

// Intelcom's status after each scan's wording.
const INTELCOM_STATUS = /:\s*normal status$/;

/** The status the latest event's own code states, for wording the map does not know. */
export function yunExpressCodeStatus(code: unknown): CarrierStatus | undefined {
  return CODE_STATUS.get(code);
}

/**
 * What the map says about one scan. Scans carry no code: the delivered code
 * comes only with the latest event and is never a scan's own. Wording stored
 * with a partner's markup reads as the adapter now writes it, without.
 */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => yunExpressStatus(withoutParcelNumber(withoutMarkup(wording)))?.stage,
  gaps: [...NOTICES].map(([wording, note]) => ({ wording, note })),
  gapNote: (_code, wording) => noticeNote(wording),
};
