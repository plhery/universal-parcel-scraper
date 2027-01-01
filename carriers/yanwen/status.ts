import type { CarrierStatus } from '../../core/result/index.js';
import { languageStageStatus, type ClassifiedStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { chinaPostRelayedStage } from '../china-post/status.js';
import { classifyStatus as colisPriveStatus } from '../colis-prive/status.js';
import { emileStage } from '../emile/status.js';
import { imileRelayedStage } from '../imile/status.js';
import { withoutCourtesy } from '../j-and-t-au/identity.js';
import { J_AND_T_AU_HOTLINE, jAndTAuRelayedStage } from '../j-and-t-au/status.js';
import { mailamericasMappedStage } from '../mailamericas/status.js';
import { morningGlobalMappedStage } from '../morning-global/status.js';
import { yweMappedStage } from '../ywe/status.js';

const WORDING = new Map<string, ClassifiedStatus>([
  ['Delivered.', { status: 'delivered', stage: 'delivered' }],
  ['Shipment out for delivery.', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['<User not at home>', { status: 'exception', stage: 'failed_attempt' }],
  ['<delivery failed>', { status: 'exception', stage: 'failed_attempt' }],
  ['<wrong address>', { status: 'exception', stage: 'failed_attempt' }],
  ['Arrived.', { status: 'in_transit', stage: 'in_transit' }],
  ['Received.', { status: 'in_transit', stage: 'in_transit' }],
  ['Batch delivery to carrier', { status: 'in_transit', stage: 'in_transit' }],
  // The same hand-over to the local carrier under LH40, in the words Yanwen gives it before restating it as the batch delivery.
  ['Handover on the truck', { status: 'in_transit', stage: 'in_transit' }],
  ['Pick up by local carrier at destination port', { status: 'in_transit', stage: 'in_transit' }],
  // China Post taking the parcel from Yanwen's batch, at the minute of its own acceptance.
  ['China Post has received the mail', { status: 'in_transit', stage: 'in_transit' }],
  // PDN Express taking the parcel over in the Netherlands after that batch, at the second of its own acceptance.
  ["We've got your package.", { status: 'in_transit', stage: 'in_transit' }],
  // A forwarder's leg after that hand-over, in its own words: its origin warehouse receives the parcel already on its
  // way, dispatches it, trucks it to the airport and flies it, under Yanwen's LH20 milestone.
  ['Received at Origin Warehouse', { status: 'in_transit', stage: 'in_transit' }],
  ['Dispatched', { status: 'in_transit', stage: 'in_transit' }],
  ['In transit to the airport', { status: 'in_transit', stage: 'in_transit' }],
  ['Flight', { status: 'in_transit', stage: 'in_transit' }],
  // The UK last mile's intake after that pickup, an hour before its depot's own acceptance: on the way, not Yanwen's.
  ['Item Received', { status: 'in_transit', stage: 'in_transit' }],
  // Its delivery office's round, before the LM40 delivery, as Royal Mail's map reads its EVGPD.
  ['Due to be delivered today by', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Due to be delivered today', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // The Norwegian last mile's receipt and loading after the batch's hand-over to it: on the way, not Yanwen's acceptance.
  ['Parcel has been received', { status: 'in_transit', stage: 'in_transit' }],
  ['Parcel is being loaded for transport', { status: 'in_transit', stage: 'in_transit' }],
  ['Custom Clearance in process - Import', { status: 'in_transit', stage: 'customs' }],
  // Import customs inspecting the parcel after the local carrier's pickup at the destination port, before its release.
  ['Import customs inspection', { status: 'in_transit', stage: 'customs' }],
  ['International shipment release - Import', { status: 'in_transit', stage: 'in_transit' }],
  // Canada's customs releasing the item to Canada Post, which carries it on.
  ['Item was released by Customs and is now with Canada Post for processing', { status: 'in_transit', stage: 'in_transit' }],
  // Canada Post's processing scan after that release, before its delivery round, its scan between that one and its departure,
  // and the departure itself.
  ['Item processed', { status: 'in_transit', stage: 'in_transit' }],
  ['Item in transit', { status: 'in_transit', stage: 'in_transit' }],
  ['Item departed', { status: 'in_transit', stage: 'in_transit' }],
  // A partner's hub on the way, named without its place, and a German partner's hub processing the parcel after
  // Yanwen's batch delivery to it, minutes before that partner's own take-over scan.
  ['Arrived at hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Processed at hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment processed', { status: 'in_transit', stage: 'in_transit' }],
  // DHL eCommerce's hand-over to the US last mile, relayed in its own capitals; DHL eCommerce's map reads it the same.
  ['TENDERED TO DELIVERY SERVICE PROVIDER, ALLOW 1-3 DAYS FOR UPDATES FOR PACKAGES WITHIN THE US', { status: 'in_transit', stage: 'in_transit' }],
  // A South African courier's scan, which ends with the site that wrote it ("Site: … JHB"), read without it.
  ['Your parcel is currently intransit.', { status: 'in_transit', stage: 'in_transit' }],
  // A destination agent's own steps written as dotted codes: the import declaration lodged after the arrival at the
  // destination port, its clearance minutes later, and the release to the last mile after the batch handover. The
  // declaration's words are the ones results give it.
  ['customs.declared', { status: 'in_transit', stage: 'customs' }],
  ['Customs declared', { status: 'in_transit', stage: 'customs' }],
  ['customs.cleared', { status: 'in_transit', stage: 'in_transit' }],
  ['lastmile.released', { status: 'in_transit', stage: 'in_transit' }],
  ['International shipment release - Export', { status: 'in_transit', stage: 'in_transit' }],
  ['Port of destination - Arrival', { status: 'in_transit', stage: 'in_transit' }],
  ['Port of departure - Departure', { status: 'in_transit', stage: 'in_transit' }],
  ['Port of departure - Received by carrier', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at domestic terminal station', { status: 'in_transit', stage: 'in_transit' }],
  ['Yanwen facility - Outbound', { status: 'in_transit', stage: 'in_transit' }],
  // China Post's receipt after Yanwen's outbound scan: Yanwen's hand-over to the post, not the parcel's acceptance.
  ['中国邮政已收取邮件', { status: 'in_transit', stage: 'in_transit' }],
  ['Yanwen Pickup Scan', { status: 'in_transit', stage: 'accepted' }],
  // Intake lines written in the seconds after the pickup scan, the partner's label and
  // number among them: the parcel is in Yanwen's hands and has not moved yet.
  ['Processing information input', { status: 'in_transit', stage: 'accepted' }],
  ['Shipment data received', { status: 'in_transit', stage: 'accepted' }],
  ['Tracking number allocated & order ready', { status: 'in_transit', stage: 'accepted' }],
  ['Shipment order created', { status: 'in_transit', stage: 'accepted' }],
  ['Order processed by shipper', { status: 'pending', stage: 'registered' }],
  // Last-mile wording relayed without codes. Pre-advice lines come before the
  // parcel leaves China; a partner's acceptance follows Yanwen's own pickup
  // scan, so it is a handover rather than the parcel's acceptance.
  ['Pre-Shipment, USPS Awaiting Item', { status: 'pending', stage: 'registered' }],
  ['Shipment information received', { status: 'pending', stage: 'registered' }],
  ['Order data transmitted', { status: 'pending', stage: 'registered' }],
  ['Registered parcel data, parcel not dispatched yet', { status: 'pending', stage: 'registered' }],
  ['Votre Colissimo va bientôt nous être confié ! Il est en cours de préparation chez votre expéditeur.', { status: 'pending', stage: 'registered' }],
  ['Accepted at USPS Origin Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Accepted at USPS Regional Origin Facility', { status: 'in_transit', stage: 'in_transit' }],
  // USPS taking the parcel over from International Bridge in Puerto Rico, at the minute of its 'USPS in possession of item',
  // and its delivering unit's receipt hours later.
  ['Accepted at USPS Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Received by Local Unit', { status: 'in_transit', stage: 'in_transit' }],
  // USPS taking the parcel over from the line that brought it, relayed in capitals, as DHL eCommerce's map reads it.
  ['SHIPMENT ACCEPTED BY USPS', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at USPS Regional Origin Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at USPS Origin Facility', { status: 'in_transit', stage: 'in_transit' }],
  // USPS's later facility scans on the way to the delivering office, relayed the same way.
  ['Arrived at USPS Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed USPS Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at USPS Regional Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed USPS Regional Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at USPS Regional Destination Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Processed Through USPS Regional Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Processed Through USPS Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Processing at USPS Facility', { status: 'in_transit', stage: 'in_transit' }],
  // USPS's international leg to an overseas military post office, relayed without its subject.
  ['Arrived', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at USPS Destination Facility', { status: 'in_transit', stage: 'in_transit' }],
  // The addressee is not known at the address: the round ends without a delivery, as USPS's own map reads it.
  ['Addressee Unknown', { status: 'exception', stage: 'failed_attempt' }],
  // The round ending without a delivery and the next one on the next business day, as USPS's own map reads it.
  ['Redelivery Scheduled for Next Business Day', { status: 'exception', stage: 'failed_attempt' }],
  // USPS sending the parcel back to its sender after a delivery it took back, with the reason it gives: the way back
  // starts (`yanwenSentBack`), as USPS's own map reads every return to sender.
  ['Return to Sender', { status: 'exception', stage: 'exception' }],
  ['Return to Sender Processed, No Mail Receptacle', { status: 'exception', stage: 'exception' }],
  // The post office holding the parcel for the recipient to collect, as the recipient asked, after its arrival there,
  // as USPS's own map reads it.
  ['Held at Post Office, At Customer Request', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['In Transit to Next Facility, Arriving On Time', { status: 'in_transit', stage: 'in_transit' }],
  ['In Transit, Arriving On Time', { status: 'in_transit', stage: 'in_transit' }],
  // The same scan when USPS expects the parcel late: still on the way.
  ['In Transit, Arriving Late', { status: 'in_transit', stage: 'in_transit' }],
  ['Your shipment has been accepted by delivery carrier', { status: 'in_transit', stage: 'in_transit' }],
  ['Parcel Picked Up', { status: 'in_transit', stage: 'in_transit' }],
  // Yanwen sending the parcel on to InPost after its outbound scan.
  ['Despatched and en route to Inpost', { status: 'in_transit', stage: 'in_transit' }],
  ['Your shipment has arrived at sorting center', { status: 'in_transit', stage: 'in_transit' }],
  ['Your shipment is in process at sorting center', { status: 'in_transit', stage: 'in_transit' }],
  // A partner's manifest as the parcel leaves Yanwen's facility, then the destination leg's
  // release from customs, intake and arrival at the delivery office.
  ['Manifest created', { status: 'in_transit', stage: 'in_transit' }],
  // DHL's own line once Yanwen's facility has sent the parcel on to it.
  ['The shipment is in transit to DHL', { status: 'in_transit', stage: 'in_transit' }],
  // DHL's round in Germany, in the words its own map reads as out for delivery.
  ['The shipment has been loaded onto the delivery vehicle', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // DHL eCommerce's distribution centre in the United States taking the parcel in after Yanwen's batch handover at
  // the destination port, a handover rather than the parcel's acceptance, then leaving it.
  ['PACKAGE RECEIVED AT DHL ECOMMERCE DISTRIBUTION CENTER', { status: 'in_transit', stage: 'in_transit' }],
  ['DEPARTURE ORIGIN DHL ECOMMERCE FACILITY', { status: 'in_transit', stage: 'in_transit' }],
  // A destination partner's intake and transfer scans after Yanwen's batch handover at the
  // destination port; its order before the parcel leaves China is a notice.
  ['Shipment under processing at origin hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment received', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment despatched to transshipment hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Out customs authorities', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at destination', { status: 'in_transit', stage: 'in_transit' }],
  ['Handled by local carrier', { status: 'in_transit', stage: 'in_transit' }],
  // The destination partner's departure from its hub after the batch handover and its arrival at the
  // next depot, as DPD Romania words them.
  ['Departure Scan', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrival Scan', { status: 'in_transit', stage: 'in_transit' }],
  // The same partner's office taking the parcel in from Yanwen's batch, and its missed round sending the parcel to
  // an office, written without a space after the comma.
  ['Received in Office', { status: 'in_transit', stage: 'in_transit' }],
  ['Unsuccessful Delivery,Routed to office', { status: 'exception', stage: 'failed_attempt' }],
  // The last mile's record of the order after the batch reached it, and a partner's code relayed as it is between
  // Yanwen's outbound scan and the port of departure: the parcel is under way in both.
  ['Order received from the sender', { status: 'in_transit', stage: 'in_transit' }],
  // DHL eCommerce Netherlands's scans after Yanwen's batch delivery to it, relayed without its codes: its sorting centre
  // (PARCEL_SORTED_AT_HUB), the delivery booked at its CityHub (INFORMATION_ON_DELIVERY_TRANSMITTED) and in a courier's
  // route (DELIVERY_PLANNED_IN_ROUTE), all in transit as its own map reads them.
  ['Processed at the sorting center', { status: 'in_transit', stage: 'in_transit' }],
  ['Delivery planned at the CityHub', { status: 'in_transit', stage: 'in_transit' }],
  ['Delivery planned in the route of the courier', { status: 'in_transit', stage: 'in_transit' }],
  // Its arrival at the local depot (PARCEL_ARRIVED_AT_LOCAL_DEPOT), relayed without the code at the same minute.
  ['Arrived in your region', { status: 'in_transit', stage: 'in_transit' }],
  // Relay's step, relayed as its key, and the words Relay's page and results give it.
  ['preparing_customer_collection', { status: 'in_transit', stage: 'in_transit' }],
  ['Preparing your parcel for collection', { status: 'in_transit', stage: 'in_transit' }],
  // USPS's scans relayed in capitals, a last mile's processing between its transit scans, and a destination post's
  // notice that the item waits at the office its place names.
  ['ARRIVAL AT POST OFFICE', { status: 'in_transit', stage: 'in_transit' }],
  ['PROCESSED THROUGH USPS SORT FACILITY', { status: 'in_transit', stage: 'in_transit' }],
  ['In Processing at Local Facility.', { status: 'in_transit', stage: 'in_transit' }],
  ['Can be collected at', { status: 'in_transit', stage: 'ready_for_pickup' }],
  // A partner's warehouse abroad taking the parcel in: the parcel is on its way.
  ['Oversea Warehouse - Inbound', { status: 'in_transit', stage: 'in_transit' }],
  // A line's rows from the posting to the last mile: the parcel mailed, the posting list closed, the facility's
  // departure to the line, the international airport's arrival and the airport's pickup after the flight, the
  // destination's clearance begun (in the line's own spelling, and as results show it) and completed, the warehouse's handover, the hand-over to
  // the delivering courier, which is no round yet, and the courier's own scans on the way.
  ['Time at which your consignment was mailed', { status: 'in_transit', stage: 'accepted' }],
  ['Closure posting list', { status: 'in_transit', stage: 'in_transit' }],
  ['Depart from facility to service provider', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at the International airport', { status: 'in_transit', stage: 'in_transit' }],
  ['Airport shipment pickup', { status: 'in_transit', stage: 'in_transit' }],
  // The cargo given up after the flight, not the parcel's delivery.
  ['Delivered by airline', { status: 'in_transit', stage: 'in_transit' }],
  ['begin cleance', { status: 'in_transit', stage: 'customs' }],
  ['Customs clearance started', { status: 'in_transit', stage: 'customs' }],
  ['Customs Clearance Completed', { status: 'in_transit', stage: 'in_transit' }],
  ['Warehouse handover, awaiting scanning, extraction, and internet access', { status: 'in_transit', stage: 'in_transit' }],
  ['Your package has been handed over to the courier supplier', { status: 'in_transit', stage: 'in_transit' }],
  ['On the way', { status: 'in_transit', stage: 'in_transit' }],
  ['Scan receipt', { status: 'in_transit', stage: 'in_transit' }],
  // A line's rows for the parcel on its way to the destination country, and in it before its post's own scans.
  ['Parcel is on the way to destination country', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at destination country', { status: 'in_transit', stage: 'in_transit' }],
  // A Belgian partner's hub taking the batch in and sending it on, minutes after the handover.
  ['Incoming scan at facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Outgoing scan at facility', { status: 'in_transit', stage: 'in_transit' }],
  // The destination partner's post office holding the parcel for the recipient to collect.
  ['Prepared for Self-collecting by Consignee', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['Transport to delivery centre', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at delivery centre', { status: 'in_transit', stage: 'in_transit' }],
  ['Your shipment has been processed at sorting center and ready for shipping', { status: 'in_transit', stage: 'in_transit' }],
  ['Your shipment has departed from the transit origin', { status: 'in_transit', stage: 'in_transit' }],
  ['Your shipment has arrived at the transit destination', { status: 'in_transit', stage: 'in_transit' }],
  ['Parcel dispatched to be delivered', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Your shipment is out for delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // Its missed delivery, whatever reason the brackets give (`keyed`).
  ['Your shipment delivery attempt failed […]', { status: 'exception', stage: 'failed_attempt' }],
  // The partner's courier leaving the parcel at a pickup point ends the round; the shop checks it in a minute later,
  // and only then can it be collected. Yanwen's coded copies are GTMS_STA_SIGNED and GTMS_PUDO_INBOUND.
  ['Your package has been processed by the courier. We will notify you when it is ready for pickup at the point.', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Your shipment has arrived at parcelshop and you‘ll receive pickup instructions shortly', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // Nova Poshta's leg in Ukraine, from the flight out of Hong Kong through customs at the border
  // to its branch, relayed in Yanwen's English. Customs holds the parcel at its terminal until the
  // clearance.
  ['He left the airport', { status: 'in_transit', stage: 'in_transit' }],
  ['An order for delivery to the destination country has been issued', { status: 'in_transit', stage: 'in_transit' }],
  ['The consignment arrived in the destination country', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment is in transit', { status: 'in_transit', stage: 'in_transit' }],
  ['Delivered to customs terminal', { status: 'in_transit', stage: 'customs' }],
  ['Customs clearance is complete', { status: 'in_transit', stage: 'in_transit' }],
  ['Left the customs terminal', { status: 'in_transit', stage: 'in_transit' }],
  ['The shipment goes to the recipient', { status: 'in_transit', stage: 'in_transit' }],
  ['At the terminal of the destination city', { status: 'in_transit', stage: 'in_transit' }],
  ['In the New Post Office', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // The branch's hold ending uncollected: the parcel goes to storage, unclaimed, then to the
  // unclaimed cargo area. Its "Delivery is not possible", at the second of the storage, tried no
  // door: the parcel waited at the branch, so it is the same exception.
  ['Sent to storage', { status: 'exception', stage: 'exception' }],
  ['Unsolicited shipment', { status: 'exception', stage: 'exception' }],
  ['Delivery is not possible', { status: 'exception', stage: 'exception' }],
  ['Parcel accepted in the unclaimed cargo area', { status: 'exception', stage: 'exception' }],
  // The return received back by the shipper, the row the parcel's Returned category comes with.
  ['Package return, Received by shipper', { status: 'exception', stage: 'returned' }],
  // A last-mile partner's sorting centre taking the parcel in on its way back, weeks after its "will be returned to its
  // origin": a return under way, not yet with the shipper.
  ['Your return shipment arrived at sorting center', { status: 'exception', stage: 'exception' }],
  // That notice itself, after the partner's failed attempts: the return starts, the parcel is not back yet.
  ['Your shipment will be returned to its origin', { status: 'exception', stage: 'exception' }],
  // A line's intake row, written in the second of Yanwen's pickup scan: in Yanwen's hands, not moved yet.
  ['Shipment Data Uploaded', { status: 'in_transit', stage: 'accepted' }],
  // A line's own rows through a transit country to the last mile, after the release at the destination port.
  ['Arrived in transit country/region.', { status: 'in_transit', stage: 'in_transit' }],
  ['Leaving transit country/regio.', { status: 'in_transit', stage: 'in_transit' }],
  ['Received by local delivery company.', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at local delivery center.', { status: 'in_transit', stage: 'in_transit' }],
  ['Out for delivery.', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // The Belgian last mile's day of the round and its postman's start, before the LM40 delivery.
  ['Out for delivery (On the way)', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // The last mile collecting the parcel after the batch delivery, the destination port's pickup and the customs release:
  // a hand-over on the way, not the parcel's acceptance.
  ['Picked up by last mile carrier', { status: 'in_transit', stage: 'in_transit' }],
  // That last mile's warehouse taking the parcel in and giving it the pickup point it will go to, and the parcel on its
  // way there, as GAASH's own map reads them: on the way, not yet ready to collect, whatever the category says.
  ['Entered w/h - assigned to pickup point', { status: 'in_transit', stage: 'in_transit' }],
  ['On the way to pickup location', { status: 'in_transit', stage: 'in_transit' }],
  // International Bridge's receipt in the United States after the batch delivery to it: a hand-over on the way, not
  // the parcel's acceptance, which International Bridge's own map reads it as.
  ['Package Received By IB', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at Destinated Airport', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at customs clearance warehouse', { status: 'in_transit', stage: 'customs' }],
  // A destination's bonded warehouse taking the parcel in a day after the arrival at the destination port, then the
  // release from customs minutes later.
  ['Parcel arrived at bonded warehouse', { status: 'in_transit', stage: 'customs' }],
  ['Customs cleared', { status: 'in_transit', stage: 'in_transit' }],
  // The last mile's intake after the batch delivery to it, Canada Post's arrival after its departure, DHL's parcel centre
  // after the release and its centre in the recipient's region, and the US hand-over to USPS.
  ['Received at Local Delivery Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Item arrived', { status: 'in_transit', stage: 'in_transit' }],
  ['The shipment has been processed in the parcel center of origin', { status: 'in_transit', stage: 'in_transit' }],
  ['The shipment arrived in the region of recipient and will be transported to the delivery base in the next step.', { status: 'in_transit', stage: 'in_transit' }],
  ['Depature Scan: Enroute to USPS', { status: 'in_transit', stage: 'in_transit' }],
  // A last mile's failed attempts, its reason written after its headline repeated, and with no access to the door.
  ['Delivery attempt unsuccessful.Delivery attempt unsuccessful.Recipient not at home', { status: 'exception', stage: 'failed_attempt' }],
  ['Attempted Delivery,Unable to access', { status: 'exception', stage: 'failed_attempt' }],
  // A leg into Canada. Yanwen's terminal tenders the parcel to the line-haul minutes after its
  // outbound scan, before the export release, so the tender is no delivery round. Then the
  // release from customs, the partner's arrival and the delivering carrier's intake, terminals and way between them,
  // until its driver loads the parcel for the round, which Yanwen files as out for delivery.
  ['Tendered for Delivery', { status: 'in_transit', stage: 'in_transit' }],
  ['Cleared Customs', { status: 'in_transit', stage: 'in_transit' }],
  ['Scanned arrived at FB Canada', { status: 'in_transit', stage: 'in_transit' }],
  ['Received from Prior Carrier', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at Post Office', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at Terminal Location', { status: 'in_transit', stage: 'in_transit' }],
  // The truck back at its terminal hours after its attempt failed, written without a space after the comma: the
  // missed delivery stands until the next round.
  ['Arrived at Terminal Location,Missed Delivery', { status: 'exception', stage: 'failed_attempt' }],
  ['En Route to Delivery Location', { status: 'in_transit', stage: 'in_transit' }],
  ['Loaded on Truck', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // A leg into Turkey, each line a scan in plain words and the postal event it records, from the dispatch
  // through the destination post and import customs to the collection point that holds the parcel for pickup.
  ['Shipment sent from destination transit centre,Despatched to overseas', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment received at Post Office,Arrival at Destination Post', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment arrived at overseas hub/ branch,Arrival at Processing Center', { status: 'in_transit', stage: 'in_transit' }],
  ['IN TRANSIT,Present to Import Customs', { status: 'in_transit', stage: 'customs' }],
  ['Shipment released from customs/ government check point,Released from Custom', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment hold for collection,Receive item at collection point for pick-up', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // La Poste's own sentences on a parcel bound for France, read as La Poste's map reads their codes: its
  // platforms and the local sort in transit, the sort into the morning's round (DISTOU/MD1) out for delivery.
  ['Votre colis est en transit sur nos plateformes logistiques.', { status: 'in_transit', stage: 'in_transit' }],
  ['Votre Colissimo est en cours de traitement sur le site de tri local.', { status: 'in_transit', stage: 'in_transit' }],
  ['Votre colis est sur son site de distribution. Nous le préparons pour le mettre en livraison.', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // Its round that could not deliver for an incomplete address while it looks for the rest: a problem, as La Poste's map
  // reads an incomplete or wrong address.
  ["l'adresse de livraison est incomplète et nous ne pouvons pas vous livrer votre colis. Nous sommes à la recherche d'informations complémentaires nous permettant d'assurer la bonne livraison de votre colis. Vous pouvez contacter notre service clients pour apporter les compléments nécessaires.", { status: 'exception', stage: 'exception' }],
  // A forwarder's leg after Yanwen's outbound scan, worded as First Line's and read as its map reads them: the
  // warehouse scans, China's export declaration before the flight, the landing and import release, the broker handing
  // the parcel to GOFO, then GOFO's hubs. GOFO loads the truck minutes before the hub's departure scan: no round yet.
  // Then GOFO's delivery station receives the parcel and sends it out on its round.
  ['Barcode scanning', { status: 'in_transit', stage: 'in_transit' }],
  ['Packaged', { status: 'in_transit', stage: 'in_transit' }],
  ['Warehouse Scan', { status: 'in_transit', stage: 'in_transit' }],
  ['Leaving Scan', { status: 'in_transit', stage: 'in_transit' }],
  ['Export customs declaration completed', { status: 'in_transit', stage: 'in_transit' }],
  ['Hand over to airline', { status: 'in_transit', stage: 'in_transit' }],
  ['Next stop destination airport', { status: 'in_transit', stage: 'in_transit' }],
  ['Flight take off', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at destination airport', { status: 'in_transit', stage: 'in_transit' }],
  ['The package has been cleared through customs', { status: 'in_transit', stage: 'in_transit' }],
  ['Customs broker picked it up', { status: 'in_transit', stage: 'in_transit' }],
  ['The package has been transferred to the service provider', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at GOFO Regional Hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Loaded on Vehicle', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed GOFO Regional Hub', { status: 'in_transit', stage: 'in_transit' }],
  ['In Transit to Next Facility', { status: 'in_transit', stage: 'in_transit' }],
  // The last-mile partner's rows after the container reached it: loaded, leaving a facility, and at the next one.
  ['Loaded onto a vehicle', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at the next Facility', { status: 'in_transit', stage: 'in_transit' }],
  // A last-mile partner's hubs and warehouse in its own names for them, the days after the hand-over to the service
  // provider: the parcel goes on.
  ['Arrived at Origin Hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed Origin Hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at Destination Hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed Destination Hub', { status: 'in_transit', stage: 'in_transit' }],
  // The same partner in the Philippines: the hand-over to it after the import release, with the operation and the
  // warehouse that booked it, then its hubs on the way.
  ['Handed Over to Last Mile: Event Generated From …', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at Transit Hub', { status: 'in_transit', stage: 'in_transit' }],
  ['In Transit to Next Sorting Hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived At Warehouse', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at GOFO Delivery Station', { status: 'in_transit', stage: 'in_transit' }],
  ['Out for Delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // The same round naming the hour the courier expects to deliver by, listed as "…".
  ['Out for Delivery, Expected Delivery by …', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Out for Delivery, Expected Delivery Between …', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // A destination post's round, then the card it left after missing the recipient, saying where to collect the item.
  ['Item out for delivery', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Notice card left indicating where and when to pick up item', { status: 'exception', stage: 'failed_attempt' }],
  // A destination courier's transit hub, its delivery task and its sorting, after the import release and the pickup at
  // the destination port, and Poste Italiane's first scan after Yanwen's batch handover: the journey going on.
  ['ARRIVE TRANSITHUB', { status: 'in_transit', stage: 'in_transit' }],
  ['TASK ASSIGNED', { status: 'in_transit', stage: 'in_transit' }],
  ['ORDER SORTED', { status: 'in_transit', stage: 'in_transit' }],
  // The delivering carrier's station scanning the parcel out, minutes before its out-for-delivery row.
  ['OUTBOUND SCANNED', { status: 'in_transit', stage: 'in_transit' }],
  ['First parcel scan along Poste Italiane’s logistic network', { status: 'in_transit', stage: 'in_transit' }],
  // A postal leg after the pickup at the destination port: the partner posting the item at a post office, which is a
  // handover rather than the parcel's acceptance, the destination post's arrival awaiting customs weeks later, and its
  // dispatch to and arrival at the delivery office minutes before the delivery scan.
  ['Item posted over the counter', { status: 'in_transit', stage: 'in_transit' }],
  ['International arrival - awaiting clearance', { status: 'in_transit', stage: 'customs' }],
  ['Dispatch out to domestic location', { status: 'in_transit', stage: 'in_transit' }],
  ['Item arrived at delivery office', { status: 'in_transit', stage: 'in_transit' }],
  // The partners' scans on their way to the last mile and in it: the transshipment hub's flight, DHL eCommerce's facility,
  // the airport terminal's pickup, UniUni's and UPS's receipts and departures, and UPS's in transit between them.
  ['UPLIFTED FROM TRANSSHIPMENT HUB', { status: 'in_transit', stage: 'in_transit' }],
  ['ARRIVAL DESTINATION DHL ECOMMERCE FACILITY', { status: 'in_transit', stage: 'in_transit' }],
  ['PROCESSED', { status: 'in_transit', stage: 'in_transit' }],
  ['Package processed', { status: 'in_transit', stage: 'in_transit' }],
  ['COLLECTED FROM AIRPORT TERMINAL', { status: 'in_transit', stage: 'in_transit' }],
  ['Parcel received by UniUni', { status: 'in_transit', stage: 'in_transit' }],
  ['Parcel received at UniUni Sorting Hub.', { status: 'in_transit', stage: 'in_transit' }],
  ['Parcel sent to local UniUni warehouse for delivery', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at UPS Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed UPS Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['In Transit', { status: 'in_transit', stage: 'in_transit' }],
  // The post office's receipt of a UPS Mail Innovations parcel, days after Yanwen's hand-over, as UPS's own map reads it.
  ['Shipment Received, Package Acceptance Pending', { status: 'in_transit', stage: 'in_transit' }],
  // UPS's notice of a delay, after a round that did not deliver: the parcel is in transit again, as UPS's own map reads
  // its delays, not still on that round.
  ['Your package may be delayed. We are adjusting delivery plans as quickly as possible.', { status: 'in_transit', stage: 'in_transit' }],
  // A Japanese partner preparing to ship, after Yanwen's outbound scan and before the domestic terminal's arrival.
  ['出荷準備中', { status: 'in_transit', stage: 'in_transit' }],
  // USPS's parcel between its facilities, expected late, relayed on its day.
  ['In Transit to Next Facility, Arriving Late', { status: 'in_transit', stage: 'in_transit' }],
  // A destination agent's rows after the port of destination's arrival: the notice of the flight's arrival, its vehicle
  // at the cargo terminal, its intake after the local carrier's pickup, and the local courier's pickup under LH40.
  ['Received NOA', { status: 'in_transit', stage: 'in_transit' }],
  ['Vehicle Arrives at the cargo terminal', { status: 'in_transit', stage: 'in_transit' }],
  ['Inbound', { status: 'in_transit', stage: 'in_transit' }],
  ['Local Courier Pickup', { status: 'in_transit', stage: 'in_transit' }],
  // Speedy's courier in Bulgaria collecting the parcel from that agent, an acceptance in Speedy's own map: here it is a
  // hand-over on the way, minutes before Yanwen's batch delivery to the carrier.
  ['Courier Pick-up', { status: 'in_transit', stage: 'in_transit' }],
  // J&T Malaysia's collection of the parcel from the line, then its scan as the courier sets out with it.
  ['Parcel Pickup', { status: 'in_transit', stage: 'in_transit' }],
  ['Delivery Scan', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // A destination agent's release of the goods after the local carrier's pickup at the port, and Yanwen's own words for
  // the hand-over to the last mile under LH40.
  ['Goods Released', { status: 'in_transit', stage: 'in_transit' }],
  ['Delivery to last mile operator', { status: 'in_transit', stage: 'in_transit' }],
  // That local courier's receipt of the parcel, worded without a stop, then its arrival at the delivery station an hour
  // before the round: on the way.
  ['Received', { status: 'in_transit', stage: 'in_transit' }],
  ['Arriving at the delivery station', { status: 'in_transit', stage: 'in_transit' }],
  // A forwarder's line in Chinese after Yanwen's batch delivery to it: the export declaration and the hand-over before
  // the trunk flight, the flight under LH20 and LH30, the import clearance under way and done, and the destination's
  // central warehouse. The destination can come first in 【】 ("【…】清关完成").
  ['报关中', { status: 'in_transit', stage: 'in_transit' }],
  ['交接完成', { status: 'in_transit', stage: 'in_transit' }],
  ['干线航班起飞', { status: 'in_transit', stage: 'in_transit' }],
  ['干线航班落地', { status: 'in_transit', stage: 'in_transit' }],
  ['清关中', { status: 'in_transit', stage: 'customs' }],
  ['清关完成', { status: 'in_transit', stage: 'in_transit' }],
  ['派送到中心仓', { status: 'in_transit', stage: 'in_transit' }],
  // Another line's warehouse in China scanning the parcel in and out after Yanwen's facility sent it, its hand-over to the
  // trunk haul, and the start of the import clearance that 清关完成 ends.
  ['扫描入库', { status: 'in_transit', stage: 'in_transit' }],
  ['包裹出库', { status: 'in_transit', stage: 'in_transit' }],
  ['交干', { status: 'in_transit', stage: 'in_transit' }],
  ['清关开始', { status: 'in_transit', stage: 'customs' }],
  // A line that writes each scan with its group or its result: the order's data in the seconds after Yanwen's pickup scan,
  // the port's centre, China's export customs, the flights under LH20 and LH30, then the destination's customs.
  ['Hand over documents_Electronic data received', { status: 'in_transit', stage: 'accepted' }],
  ['Inbound in the port center/transfer center_SUCCESS', { status: 'in_transit', stage: 'in_transit' }],
  ['Outbound from the port center/transfer center_SUCCESS', { status: 'in_transit', stage: 'in_transit' }],
  ['International express_Domestic customs clearance began', { status: 'in_transit', stage: 'customs' }],
  ['International express_Released by export customs', { status: 'in_transit', stage: 'in_transit' }],
  ['Flight departure_SUCCESS', { status: 'in_transit', stage: 'in_transit' }],
  ['Flight arrival_SUCCESS', { status: 'in_transit', stage: 'in_transit' }],
  ['International express_Shipment Customs Update', { status: 'in_transit', stage: 'customs' }],
  ['International express_Clearance is completed', { status: 'in_transit', stage: 'in_transit' }],
  // Yanwen's collection of a batch in China and the hub it passes through.
  ['Collection', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrive Hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Depart Hub', { status: 'in_transit', stage: 'in_transit' }],
  // A forwarder's line to India: its scans in China, the flight, the customs release, then Blue Dart's pickup, a
  // hand-over on the way, which the shared rules read as an acceptance.
  ['收货扫描', { status: 'in_transit', stage: 'in_transit' }],
  ['已称重', { status: 'in_transit', stage: 'in_transit' }],
  ['已打包', { status: 'in_transit', stage: 'in_transit' }],
  ['空运预报', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed From Origin', { status: 'in_transit', stage: 'in_transit' }],
  // China Post's flight in Yanwen's own English on a line to Brazil: the airline's receipt, then the departure under LH20
  // and the landing under LH30.
  ['Airline receiving', { status: 'in_transit', stage: 'in_transit' }],
  ['Departure by airline', { status: 'in_transit', stage: 'in_transit' }],
  ['Aircraft arrival', { status: 'in_transit', stage: 'in_transit' }],
  // The delivering post's own words on a line to Australia: China Post's two steps in the destination, then Australia
  // Post's customs hold and its sorting, each read as that post's map reads it.
  ['Arrive at the place of delivery', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrive at the processing center at the place of delivery', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived awaiting clearance (Inbound)', { status: 'in_transit', stage: 'customs' }],
  ['Item processed at sorting facility', { status: 'in_transit', stage: 'in_transit' }],
  // That line's rows as 17TRACK translates them. China Post's hand-over to the carrier and export customs' presentation
  // and release read as its own map reads them. So do Correios' transfer, its receipt at the sending post's export unit
  // and the declaration it sends to Brazil's customs; the posting it names is Yanwen's hand-over, not the acceptance.
  ['Delivered to the carrier for transportation', { status: 'in_transit', stage: 'in_transit' }],
  ['Sent to export customs', { status: 'in_transit', stage: 'customs' }],
  ['Export Customs/Release', { status: 'in_transit', stage: 'in_transit' }],
  ['Posted object', { status: 'in_transit', stage: 'in_transit' }],
  ['Object received at the export unit in the country of origin', { status: 'in_transit', stage: 'in_transit' }],
  ['Object in transfer - please wait', { status: 'in_transit', stage: 'in_transit' }],
  ['Information sent for analysis by the customs authority/consenting bodies', { status: 'in_transit', stage: 'customs' }],
  ['Flight Arrived', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment Received at Customs Facility', { status: 'in_transit', stage: 'customs' }],
  ['Shipment Released by Customs', { status: 'in_transit', stage: 'in_transit' }],
  ['Picked Up', { status: 'in_transit', stage: 'in_transit' }],
  // After the hand-over to the carrier and its hub's departure: the parcel waits for its next leg.
  ['Ready for Departure', { status: 'in_transit', stage: 'in_transit' }],
  // BUFFALO's line to South Africa. Its map starts and clears the parcel; here its warehouse takes it over from Yanwen,
  // on the way, and "Clearance finished" ends the clearance. The local courier's rows name its site, which `bare` drops.
  ['Outbound from Buffalo china warehouse', { status: 'in_transit', stage: 'in_transit' }],
  ['Awaiting departure confirmation', { status: 'in_transit', stage: 'in_transit' }],
  ['International Shipping', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrival at South Africa customs', { status: 'in_transit', stage: 'customs' }],
  ['Clearance finished', { status: 'in_transit', stage: 'in_transit' }],
  ['Buffalo airport warehouse received', { status: 'in_transit', stage: 'in_transit' }],
  ['Outbound and start the next transfer phase', { status: 'in_transit', stage: 'in_transit' }],
  ['The parcel has been picked up from Buffalo.', { status: 'in_transit', stage: 'in_transit' }],
  ['The parcel has been scanned inbound.', { status: 'in_transit', stage: 'in_transit' }],
  ['The parcel out bound for delivery.', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // Other lines' data and facilities on the way, and the destination's customs.
  ['Customs Data received – shipment on route to destination country', { status: 'in_transit', stage: 'in_transit' }],
  ['Customs Data processed– shipment on route to destination country', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment Delayed', { status: 'in_transit', stage: 'in_transit' }],
  ['Departed warehouse', { status: 'in_transit', stage: 'in_transit' }],
  ['Received at warehouse', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment arrived to destination country', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment arrived to sorting hub', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment released from the customs and is on the way', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment has left the transit hub and is moving forward', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at transit station', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment is under customs review', { status: 'in_transit', stage: 'customs' }],
  // The destination's posts and couriers receiving the parcel after the flight, a hand-over on the way that the shared
  // rules read as an acceptance: USPS, PostNL's batch and centre, and Early Bird in English and Swedish.
  ['Accepted at USPS Destination Sort Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['The shipment is handed over in bulk, final acceptance of the item to be confirmed', { status: 'in_transit', stage: 'in_transit' }],
  ['Consignment received at the PostNL Acceptance Centre', { status: 'in_transit', stage: 'in_transit' }],
  ['Early Bird has received your package.', { status: 'in_transit', stage: 'in_transit' }],
  ['Early Bird har tagit emot ditt paket.', { status: 'in_transit', stage: 'in_transit' }],
  // Their steps before the round.
  ['The item is processed at the PostNL sorting center', { status: 'in_transit', stage: 'in_transit' }],
  ['Enviado;Te entregaremos tu envío lo antes posible.', { status: 'in_transit', stage: 'in_transit' }],
  ['The freight handler received the notification of arrival of the shipment', { status: 'in_transit', stage: 'in_transit' }],
  ['The freight handler collected the shipment at the airport', { status: 'in_transit', stage: 'in_transit' }],
  ['In transit along Poste Italiane’s logistic network', { status: 'in_transit', stage: 'in_transit' }],
  // The parcel at the point it is collected from: Packeta's branch or Z-BOX and Omniva's parcel machine, at the second
  // each one's own scan says it is ready to collect.
  ['Packet has arrived at the final destination.', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['A notification of shipment arrival has been sent', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['Scheduled for delivery', { status: 'in_transit', stage: 'in_transit' }],
  // Canada Post putting a missorted item back on its way, as its own map reads it, and another courier's round.
  ['Item re-routed due to processing error; possible delay', { status: 'in_transit', stage: 'in_transit' }],
  ['Out for delivery with our courier', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // Canada Post's new label at a processing plant, as its own map reads it, and Canada's customs releasing the parcel after
  // their examination, which the feed writes after Canada Post's own scan of that release.
  ['LABEL CORRECTION APPLIED', { status: 'in_transit', stage: 'in_transit' }],
  ['POST CUSTOMS EXAMINATION - GOODS RELEASED', { status: 'in_transit', stage: 'in_transit' }],
  ['Item has been presented to Canada Border Services Agency for customs review', { status: 'in_transit', stage: 'customs' }],
  ['Detained by local customs for inspection', { status: 'in_transit', stage: 'customs' }],
  // Freightways Global's rows in New Zealand, as its own map reads them.
  ['Customs cleared in NZ', { status: 'in_transit', stage: 'in_transit' }],
  ['Handed over to final mile carrier.', { status: 'in_transit', stage: 'in_transit' }],
  ['Your parcel is in transit to delivery depot', { status: 'in_transit', stage: 'in_transit' }],
  ['CBIN Internal Code Only', { status: 'in_transit', stage: 'in_transit' }],
  // Swiss Post's rows on the way in: its office of exchange and its customs have the item, which Yanwen accepted in China.
  ['Arrival in destination country', { status: 'in_transit', stage: 'in_transit' }],
  ['Completion of customs clearance process', { status: 'in_transit', stage: 'in_transit' }],
  ['Item accepted from customs office', { status: 'in_transit', stage: 'in_transit' }],
  ['Item received at OE (OE)', { status: 'in_transit', stage: 'in_transit' }],
  ['Item has left OE for domestic channels (OE)', { status: 'in_transit', stage: 'in_transit' }],
  // A last mile in the United States after the hand-over to it: its facility processing the parcel, then the way to the one
  // that delivers it and the arrival there.
  ['Processing at Designated Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['In transit to destination facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrival at Destination Facility', { status: 'in_transit', stage: 'in_transit' }],
  ['Sorting - forwarding', { status: 'in_transit', stage: 'in_transit' }],
  // A last mile's rounds in Canada that found nobody home or the business closed, its next round, and the parcel kept back.
  ['Undeliverable - Apartment No Answer', { status: 'exception', stage: 'failed_attempt' }],
  ['Undeliverable - Business Not Open', { status: 'exception', stage: 'failed_attempt' }],
  ['Out for Delivery Second Attempt', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  // Another last mile there: a parcel on the wrong truck or sorted wrongly at its terminal, a round stopped by a wrong
  // address, and the parcel kept at the terminal until the recipient answers.
  ['Loading,Carrier dispatch error', { status: 'in_transit', stage: 'in_transit' }],
  ['Loading,Mis - sort', { status: 'in_transit', stage: 'in_transit' }],
  ['Shipment Delayed,Incorrect Address', { status: 'exception', stage: 'exception' }],
  ['Shipment Delayed,Held for Consignee', { status: 'exception', stage: 'exception' }],
  // Matkahuolto's rows in Finland: its terminal, the van to the pickup point, and the point. "Delivered to parcel point"
  // is the van's stop there, not the recipient's delivery: the point takes the parcel in and calls the recipient later.
  ['Consolidated', { status: 'in_transit', stage: 'in_transit' }],
  ['Received at destination terminal', { status: 'in_transit', stage: 'in_transit' }],
  ['Waiting to be loaded for parcel point', { status: 'in_transit', stage: 'in_transit' }],
  ['Loaded for delivery to parcel point', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['Delivered to parcel point', { status: 'in_transit', stage: 'in_transit' }],
  ['Received at parcel point', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['Ready to be collected', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  // A last mile's arrival in the United States, and a destination partner's bare label before the customs declaration,
  // with the words results give it.
  ['In transit - Arrival', { status: 'in_transit', stage: 'in_transit' }],
  ['facility.arrived', { status: 'in_transit', stage: 'in_transit' }],
  ['Arrived at the facility', { status: 'in_transit', stage: 'in_transit' }],
  ['On Hold', { status: 'exception', stage: 'exception' }],
  // A delivering post's office receiving the item, before its round or its pickup notice.
  ['Arrival at the collection/delivery point', { status: 'in_transit', stage: 'in_transit' }],
  ['Event of delivery: arrival at post office', { status: 'in_transit', stage: 'in_transit' }],
]);

// Yanwen files each parcel under a category its status filter names:
// 制单完成 Info_Received, 运输途中 In_Transportation, 正在派送 Out_For_Delivery,
// 到达待取 Available_For_Pick_Up, 投递成功 Delivered, 投递失败 Undelivered,
// 包裹异常 Exception and 包裹退回 Returned. In transit spans customs and the
// partners' legs, so the newest scan names that stage. 追踪结束 End_of_Tracking
// only says Yanwen stopped following the parcel, and 查询不到 Not_Found is absence.
const CATEGORY = new Map<string, { status: CarrierStatus; stage?: Stage }>([
  ['制单完成', { status: 'pending', stage: 'registered' }],
  ['运输途中', { status: 'in_transit' }],
  ['正在派送', { status: 'out_for_delivery', stage: 'out_for_delivery' }],
  ['到达待取', { status: 'out_for_delivery', stage: 'ready_for_pickup' }],
  ['投递成功', { status: 'delivered', stage: 'delivered' }],
  ['投递失败', { status: 'exception', stage: 'failed_attempt' }],
  ['包裹异常', { status: 'exception', stage: 'exception' }],
  ['包裹退回', { status: 'exception', stage: 'returned' }],
]);

// The timeline marks the delivery scan with its LM40 milestone icon, whatever
// wording the last-mile carrier used for it.
const DELIVERY_ICON = 'LM40';

// Partner wording can prefix its facility in full-width brackets, or its
// country's code and a dot: "UA.In the New Post Office". Removing those
// observed prefixes makes the remaining exact wording reusable. A scan that is
// only the code keeps it.
const withoutPrefix = (description: string) => description.replace(/^【[^】]*】\s*/, '').replace(/^[a-z]{2}\.(?=\S)/i, '').trim();

// A partner's postal event can end with its country's code: "Arrival at Destination Post (Country: TR)", and a South
// African courier's with the site that wrote it: "Your parcel is currently intransit. Site: … JHB".
const bare = (description: string) => withoutPrefix(description).replace(/\s*\(Country(?: code)?: [a-z]{2}\)$/i, '')
  .replace(/(?<=\.)\s*Site: [^.:]{1,60}$/i, '');

// J&T Express Australia's scans after Yanwen's batch handover at the destination port, relayed with its customer
// service line, are read as J&T's own map reads them, but its pickup is Yanwen's handover (`jAndTAuRelayedStage`).

// A partner's wording can come with its UTF-8 bytes read as Latin-1: "reÃ§u" for "reçu". A wording that holds such a
// pair, and whose every character is one byte of valid UTF-8, is read back; any other stays as it came.
const MISREAD_UTF8 = /[\u00c2-\u00f4][\u0080-\u00bf]/;
function reread(wording: string): string {
  if (!MISREAD_UTF8.test(wording) || /[\u0100-\uffff]/.test(wording)) return wording;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(wording, (character) => character.charCodeAt(0)));
  } catch {
    return wording;
  }
}

/**
 * A relayed scan's wording without J&T Australia's customer service line and the courtesy that offers it, as J&T's
 * own adapter keeps neither, and with a partner's misread accents read back.
 */
export const yanwenWording = (description: string): string => withoutCourtesy(reread(description).replace(J_AND_T_AU_HOTLINE, '.')).trim();

// YWE's scans in the United States after Yanwen's batch handover at the destination port, relayed without YWE's codes:
// read as YWE's own map reads them, its hub's receipt of the container and of the parcel as that handover, in transit.
const yweRelayedStage = (wording: string): Stage | undefined => yweMappedStage(wording);

// Morning Global's scans on its lines from China, after Yanwen's batch delivery to it, read as Morning Global's own map
// reads them: its collection there is that hand-over, in transit, and its record of the order names no step here.
const morningGlobalRelayedStage = (normalized: string): Stage | undefined => {
  const stage = morningGlobalMappedStage(normalized);
  return stage === 'registered' ? undefined : stage === 'accepted' ? 'in_transit' : stage;
};

// MailAmericas' scans on its lines, relayed by their words alone, without the leg that heads them and its code: each is
// read by that code, as MailAmericas' own map does.
const MAILAMERICAS_CODES: ReadonlyMap<string, string> = new Map([
  ['received at hub', 'HB-1'], ['processed in hub', 'HB-2'], ['dispatched from hub', 'HB-3'],
  ['transshipment - transfer', 'TD-3'],
  ['customs reception and presentation', 'AR-2'],
  ['received by destination customs', 'AD-1'], ['delayed by customs review', 'AD-2'], ['released', 'AD-3'],
  ['hand over to last mile provider', 'AD-7'],
  ['container reception', 'WI-2'], ['package reception at intermediate warehouse', 'WI-3'],
  ['deliver to distributor', 'RC-0'], ['received by last mile provider', 'RC-1'], ['sorting center', 'RC-2'],
  ['transit to the destination office', 'RC-3'],
  ['container entry to branch', 'LM-0'], ['received at branch', 'LM-1'], ['in distribution with postman', 'LM-2'],
  ['delivery attempt', 'LM-3'], ['ready for pick up in delivery office', 'LM-4'], ['returned for failed delivery', 'LM-5'],
  ['recipient absent', 'LM-7'], ['wrong delivery address', 'LM-9'], ['package checked', 'LM-12'],
]);
const mailamericasRelayedStage = (normalized: string): Stage | undefined => {
  const code = MAILAMERICAS_CODES.get(normalized);
  return code ? mailamericasMappedStage(code) : undefined;
};

// DAO's scans in Danish on a line into Denmark, after Yanwen's batch handover: sorted at one of its terminals, then on
// the way to the daoSHOP that will hold the parcel, which DAO's own tracker gives as Shop/16 and Shop/23.
const DAO_RELAYED: readonly (readonly [RegExp, Stage])[] = [
  [/^sorteret på: terminal [^\d,;]{1,40}$/u, 'in_transit'],
  [/^på vej til daoshop$/u, 'in_transit'],
];
const daoRelayedStage = (normalized: string): Stage | undefined => DAO_RELAYED.find(([pattern]) => pattern.test(normalized))?.[1];

// The same forwarder's rows that name places: its warehouse in China booking the parcel in, the warehouse and the
// accounts that handled it in [] ("[…] […] […] 进行处理，订单已操作入库"), then its last mile's centres abroad in 【】: the
// receiving scan naming the receiver ("【…】已做收件扫描，收件员是【…】"), the loading for the next centre and the arrival.
const FORWARDER_RELAYED: readonly RegExp[] = [
  /^(?:\[[^\][]{1,40}\] ?){1,4}进行处理[，,]订单已操作入库$/u,
  /^(?:【[^【】]{1,60}】)?已做收件扫描[，,]收件员是【[^【】]{1,40}】$/u,
  /^快件在【[^【】]{1,60}】装车[，,]正发往【[^【】]{1,60}】$/u,
  /^快件到达分拨中心【[^【】]{1,60}】$/u,
];
const forwarderRelayedStage = (normalized: string): Stage | undefined =>
  (FORWARDER_RELAYED.some((pattern) => pattern.test(normalized)) ? 'in_transit' : undefined);

// A Czech last mile's scans after Yanwen's batch handover, each naming its depot and the depot's street: its dispatch
// from one depot to the next or to one of its Z-BOX lockers, named with its street too, and its arrival at the depot that
// prepares the delivery.
const CZECH_DEPOT_RELAYED: readonly RegExp[] = [
  /^packet has been prepared to be dispatched from depo - [^.]{1,80} to depo, [^.]{1,80}\.?$/u,
  /^packet has been prepared to be dispatched from depo, .{1,100} to z-box .{1,100}$/u,
  /^your parcel has arrived at the depot [^.]{1,80}\. we[’']re now preparing it for delivery\.?$/u,
];
// The same last mile's hand-over to a locker that will hold the parcel, named with its street, its dispatch done.
const CZECH_LOCKER = /^packet has been dispatched to branch z-box .{1,100}$/u;
const czechDepotRelayedStage = (normalized: string): Stage | undefined =>
  (CZECH_LOCKER.test(normalized) || CZECH_DEPOT_RELAYED.some((pattern) => pattern.test(normalized)) ? 'in_transit' : undefined);

// Rows on Yanwen's lines that name a place or a warehouse: BUFFALO's warehouse in China taking the parcel over ("Scanned
// in at Buffalo china warehouse: […]") and its distribution centre by its city's code ("JHB DC received the parcel"), and
// Early Bird's terminal in Sweden ("Your package has arrived at the terminal in Early Bird …").
const PLACED_ON_THE_WAY: readonly RegExp[] = [
  // China Post's offices as 17TRACK translates its scans, in [] or bare: the arrival, the sorting, the departure and the
  // closing of the export dispatch (已出口直封).
  /^mail arrives at \[[^\]]{1,80}\]$/u,
  /^the mail has been sorted and ready to be sent out in the .{1,120}$/u,
  /^the mail leaves (?:the )?\[[^\]]{1,120}\] and is being sent to (?:the next station|\[[^\]]{1,80}\])$/u,
  /^\[[^\]]{1,80}\] has been exported to the direct seal$/u,
  /^scanned in at buffalo china warehouse: ?\[[^\]]{1,40}\]$/u,
  /^[a-z]{2,10} dc received the parcel$/u,
  /^your package has arrived at the terminal in .{1,80}\.$/u,
];
const placedRelayedStage = (normalized: string): Stage | undefined =>
  (PLACED_ON_THE_WAY.some((pattern) => pattern.test(normalized)) ? 'in_transit' : undefined);

// GAASH's arrival at the pickup point in Israel, relayed with the point's name, address and opening hours after an
// arrow: "Arrived at pickup location->Name:…,CityName:…,StreetName:…,HouseNumber:…,ZipCode:…,OpeningHours:…". GAASH's own
// map reads the arrival, its code 15, as ready to collect.
const PICKUP_POINT = /^arrived at pickup location->name:.{1,120},cityname:.{0,80},streetname:.{0,120},housenumber:.{0,30},zipcode:.{0,30},openinghours:.{0,240}$/u;
const pickupPointRelayedStage = (normalized: string): Stage | undefined => (PICKUP_POINT.test(normalized) ? 'ready_for_pickup' : undefined);

// Colis Privé's scans in French on its lines into France, Belgium and Luxembourg, after Yanwen's batch handover: read as
// Colis Privé's own map reads them, its take-over of the parcel as that handover, in transit. Its driver's receipt
// of the parcel before the round, which its own page does not list, is in transit too, and its leaving the parcel at the
// relay point, minutes before "Votre colis vous attend au relais", has it ready there.
const COLIS_PRIVE = /^(?:votre colis |nous avons tenté )/u;
const colisPriveRelayedStage = (normalized: string): Stage | undefined => {
  if (normalized === 'colis reçu par le distributeur') return 'in_transit';
  if (normalized === 'colis déposé en relais') return 'ready_for_pickup';
  const stage = COLIS_PRIVE.test(normalized) ? colisPriveStatus(normalized).stage : undefined;
  return stage === 'accepted' ? 'in_transit' : stage;
};

// Emile's scans in Canada after Yanwen's batch handover, read as Emile's own map reads them. Yanwen writes after a full stop
// the remark Emile's page has in brackets: "DELIVERY EXCEPTION.ADDRESS AND POSTAL CODE DO NOT MATCH".
const EMILE = /^(?:arrive at the warehouse|(?:delivery exception|delivery may be delayed due)(?:[.,] ?\S.*)?)$/;
const emileRelayedStage = (normalized: string): Stage | undefined => (EMILE.test(normalized)
  ? emileStage(normalized.replace(/^(delivery exception|delivery may be delayed due)\. ?(.+)$/, '$1 ($2)')) : undefined);

// China Post's domestic scans, which Yanwen relays in Chinese with the centre in 【】, read as China Post's own
// map reads them: "邮件离开【…】，正在发往下一站" in transit, the security check's "【…】退回" an exception. Then J&T
// Australia's, then YWE's, then iMile's in Germany, which open with iMile's centre in 【】 as iMile writes them, and the others above.
const relayedStage = (normalized: string): Stage | undefined => chinaPostRelayedStage(normalized) ?? jAndTAuRelayedStage(normalized)
  ?? yweRelayedStage(normalized) ?? imileRelayedStage(normalized) ?? daoRelayedStage(normalized) ?? colisPriveRelayedStage(normalized)
  ?? forwarderRelayedStage(normalized) ?? czechDepotRelayedStage(normalized) ?? pickupPointRelayedStage(normalized)
  ?? placedRelayedStage(normalized) ?? morningGlobalRelayedStage(normalized) ?? mailamericasRelayedStage(normalized) ?? emileRelayedStage(normalized);

function relayedStatus(description: string): ClassifiedStatus | undefined {
  const stage = relayedStage(normalizeStatusWording(description));
  return stage ? { status: languageStageStatus(stage), stage } : undefined;
}

// A courier's round can name the hour it expects to deliver by, or between: "Out for Delivery, Expected Delivery by 9:00pm",
// "Out for Delivery, Expected Delivery Between 2:00pm and 6:00pm". The map lists each as "…".
const DELIVERY_BY = /^(out for delivery, expected delivery by )(?:…|\d{1,2}:\d{2} ?[ap]m)$/;
const DELIVERY_BETWEEN = /^(out for delivery, expected delivery between )(?:…|\d{1,2}:\d{2} ?[ap]m and \d{1,2}:\d{2} ?[ap]m)$/;
// The partner's missed delivery gives its reason in brackets: "Your shipment delivery attempt failed [Recipient not at
// home]". The map lists it as "[…]", as 4PX's and YunExpress's maps read the same line.
const ATTEMPT_REASON = /^(your shipment delivery attempt failed )\[[^\]]{1,200}\]$/;
// The hand-over to the last mile names the operation and the warehouse it was booked in, listed as "…".
const BOOKED_FROM = /^(handed over to last mile: event generated from )\S.{0,59}$/;
const keyed = (normalized: string): string => normalized.replace(DELIVERY_BY, '$1…').replace(DELIVERY_BETWEEN, '$1…')
  .replace(ATTEMPT_REASON, '$1[…]').replace(BOOKED_FROM, '$1…');

// GOFO's European delivery scans say whether a PIN was used and give a door
// number. The wording keeps both; the stage is read without them.
const DELIVERY_DETAIL = /\s*,?\s*\b(?:PIN|Door NO):[^,.]*/gi;
const staged = (description: string) => description.replace(DELIVERY_DETAIL, '');

export function yanwenStatus(description: string, code?: string): ClassifiedStatus | undefined {
  if (code === DELIVERY_ICON) return { status: 'delivered', stage: 'delivered' };
  // A notice takes the stage of the scan before it (the adapter's `withNotices`).
  if (yanwenNotice(description)) return undefined;
  const wording = keyed(normalizeStatusWording(bare(staged(description))));
  return STATUS_BY_WORDING.get(wording) ?? STATUS_BY_WORDING.get(withOrWithoutStop(wording)) ?? relayedStatus(staged(description));
}

// Yanwen writes a partner's sentence with its closing full stop in one copy of a row and without it in another.
const withOrWithoutStop = (wording: string): string => (/(?<!\.)\.$/.test(wording) ? wording.slice(0, -1) : `${wording}.`);

// The partners write the same wording in capitals or not: the map reads it in `normalizeStatusWording` form.
const STATUS_BY_WORDING = new Map([...WORDING].map(([wording, status]) => [normalizeStatusWording(wording), status]));
const STAGE_BY_WORDING = new Map([...STATUS_BY_WORDING].map(([wording, { stage }]) => [wording, stage]));
const listedStage = (wording: string): Stage | undefined => STAGE_BY_WORDING.get(wording) ?? STAGE_BY_WORDING.get(withOrWithoutStop(wording));

// USPS's record of the label Yanwen made, relayed while Yanwen still has the parcel in China, at the
// label's US origin, DHL's record of the recipient's choice of a Packstation, InPost's records of
// the sender's data and of the recipient's delivery choice, and a delivering post's records of the
// item's data and of its new delivery estimate: notices that move nothing and name no place the parcel has been.
const NOTICES = new Map([
  ['LABEL CREATED', "USPS's label relayed in capitals after Yanwen's pickup and data entry: not a scan, so it keeps the stage the parcel already had."],
  ['shipping label created', "A last mile's label, relayed after Yanwen's pickup scan, at times days after the parcel left China: not a scan, so it keeps the stage the parcel already had."],
  ['Shipping Label Created, USPS Awaiting Item', "USPS's record of the label Yanwen made for it, relayed while Yanwen still has the parcel: not a scan, so it keeps the stage the parcel already had."],
  ['The recipient has selected a Packstation as the new delivery address.', "DHL's record of the recipient's choice of a Packstation, relayed while the parcel can still be in China: not a scan, so it keeps the stage the parcel already had."],
  ['Pre-shipment Info sent to carrier', "InPost's record of the sender's data reaching it, relayed while Yanwen still has the parcel: not a scan, so it keeps the stage the parcel already had."],
  ['Preference applied', "InPost's record of the recipient's delivery choice, relayed while the parcel can still be in China: not a scan, so it keeps the stage the parcel already had."],
  ['Shipping Order Created.', "A last-mile partner's order, written while Yanwen still has the parcel: not a scan, so it keeps the stage the parcel already had."],
  ['Shipment created', "A destination partner's order, written after Yanwen's facility scans and before the parcel leaves China: not a scan, so it keeps the stage the parcel already had."],
  ['Forsendelse er oprettet, afventer registrering', "DAO's order in Danish, written before the parcel leaves China, like Shipment created: not a scan, so it keeps the stage the parcel already had."],
  ['Initial item information received', "A delivering post's record of the item's data reaching it, relayed between Yanwen's export scans with \"In Transit\" as its place: not a scan, so it keeps the stage the parcel already had."],
  ['First arrival notification sent', "Matkahuolto's message to the recipient that the parcel waits at the pickup point: not a scan, so it keeps the stage the parcel already had."],
  ['EXPECTED DELIVERY DATE UPDATED', "A delivering post's new delivery estimate, relayed with its hub as the place while Yanwen still has the parcel in China: not a scan, so it keeps the stage the parcel already had."],
  ['We are aware of your parcel and are waiting for the sender to hand it over to us.', "A last mile's record of the parcel's data, relayed in the minute of Yanwen's data entry after its pickup: not a scan, so it keeps the stage the parcel already had."],
  ['International express_Other status of international express mail', "A line's catch-all row, written in the seconds after Yanwen's pickup scan: it names no step, so it keeps the stage the parcel already had."],
  ['Order Confirmed', "BUFFALO's record of the order, relayed after Yanwen's pickup: not a scan, so it keeps the stage the parcel already had."],
  ['Your delivery is booked with Early Bird.', "Early Bird's booking, relayed while Yanwen still has the parcel: not a scan, so it keeps the stage the parcel already had."],
  ['Your shipment address has been updated successfully , we wil arrange delivery according to new address', "The recipient's new address on file, relayed between the last mile's scans: it moves nothing, so it keeps the stage the parcel already had."],
  ['Order information received', "A partner's record of the order's data, without the sentence that can follow it, relayed hours after Yanwen's pickup scan or in its minute: not a scan, so it keeps the stage the parcel already had."],
  ['Sender has despatched item', "Royal Mail's notice that the sender has the parcel ready for it, relayed while Yanwen still has the parcel: not a scan, so it keeps the stage the parcel already had."],
  ...["Order information received. We're expecting your parcel to arrive with us.", 'Order Submited.', 'Waybill Generated',
    'Shipping information received. Your parcel is on its way to UniUni for delivery to you', 'Order details received', 'Parcel data received',
    'Received data', 'Order received. Shipping Label Created.', 'Forecast has been received', 'shipment data generated in NB system'].map((wording) => [wording,
    "A partner's record of the order's data, relayed before Yanwen's pickup or while Yanwen still has the parcel: not a scan, so it keeps the stage the parcel already had."]),
  ['DELIVERY MAY BE DELAYED', "A delivering partner's warning that the delivery may be late, relayed between its scans: it moves nothing, so it keeps the stage the parcel already had."],
  ['DELIVERY MAY BE DELAYED DUE TO TRANSPORTATION DELAY', "Canada Post's warning that a transportation delay may make the delivery late, relayed with its new delivery estimate days after its last scan: it moves nothing, so it keeps the stage the parcel already had."],
].map(([wording, note]) => [normalizeStatusWording(wording!), note!]));

/** Whether a scan is its country's code alone ("UA."), without words: it names no stage. */
export const yanwenCodeOnly = (description: string): boolean => /^[a-z]{2}\.$/i.test(description.trim());

// iMile's delivery day booked, between its centre's scans, with the day in angle brackets: "Scheduled to <2026-11-27> .".
const SCHEDULED_DAY = /^scheduled to <\d{4}-\d{2}-\d{2}> ?\.$/;
const SCHEDULED_NOTE = "iMile's delivery day booked, between its delivery centre's scans: it moves nothing, so it keeps the stage the parcel already had.";
// A line's estimated departure or arrival, its day and time glued to the label: "Estimated Time of Departure11/30 03:35".
// The map lists it as "…".
const ESTIMATED_TIME = /^estimated time of (?:departure|arrival) ?(?:…|(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}) \d{1,2}:\d{2}(?::\d{2})?)$/;
const ESTIMATED_NOTE = "A line's estimated departure or arrival, a forecast rather than a movement: it keeps the stage the parcel already had.";

// A partner's record, in Chinese, of the minute the parcel's electronic pre-advice reached it, written between Yanwen's
// own record of the order and its pickup: "于 2026-12-05 14:22:10 收到预录单电子信息。".
const PRE_ADVICE = /^于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} 收到预录单电子信息。?$/;
const PRE_ADVICE_NOTE = "A partner's record of the parcel's electronic pre-advice reaching it, before Yanwen's pickup: it moves nothing, so it keeps the stage the parcel already had.";

// A forwarder's record, in Chinese, of the last-mile carrier and number booked for the parcel: "已预报. Tracking number：…，Carrier：…".
// Neither is filled in while none is booked.
const LAST_MILE_BOOKED = /^已预报\. ?tracking number[：:] ?(?:…|[a-z0-9]{6,40})?[，,] ?carrier[：:] ?(?:…|[a-z][a-z .-]{1,30})?$/;
const LAST_MILE_NOTE = "A forwarder's record of the last-mile carrier and number booked for the parcel: data, so it keeps the stage the parcel already had.";

// USPS's rows that start the way back to the sender.
const SENT_BACK = /^return to sender(?: processed(?:, .+)?)?$/;

/** Whether a scan starts the way back to the sender: the scans after it are that way, and its delivery is the sender's. */
export const yanwenSentBack = (description: string): boolean => SENT_BACK.test(normalizeStatusWording(withoutPrefix(description)));

/** Whether a scan is a notice: it keeps the stage of the scan before it and names no place. */
export const yanwenNotice = (description: string): boolean => {
  const normalized = normalizeStatusWording(withoutPrefix(description));
  return NOTICES.has(normalized) || SCHEDULED_DAY.test(normalized) || ESTIMATED_TIME.test(normalized) || PRE_ADVICE.test(normalized)
    || LAST_MILE_BOOKED.test(normalized);
};

/** What the map says about one scan by its milestone icon, the only code it keeps, else its wording. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code === DELIVERY_ICON ? 'delivered'
    : yanwenNotice(wording) ? undefined : listedStage(keyed(bare(staged(wording)))) ?? relayedStage(staged(wording))),
  gaps: [
    { wording: 'ua.', note: "A partner's scan in Ukraine that Yanwen relays as its country's code alone, without words: it names no stage." },
    ...[...NOTICES].map(([wording, note]) => ({ wording, note })),
  ],
  gapNote: (_code, wording) => {
    const normalized = normalizeStatusWording(withoutPrefix(wording));
    return SCHEDULED_DAY.test(normalized) ? SCHEDULED_NOTE : ESTIMATED_TIME.test(normalized) ? ESTIMATED_NOTE
      : PRE_ADVICE.test(normalized) ? PRE_ADVICE_NOTE : LAST_MILE_BOOKED.test(normalized) ? LAST_MILE_NOTE : undefined;
  },
};

/** The parcel's status from the category on its identity field, for scans the map does not know. */
export function yanwenCategory(category: unknown): { status: CarrierStatus; stage?: Stage } | undefined {
  return typeof category === 'string' ? CATEGORY.get(category) : undefined;
}
