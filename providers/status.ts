/**
 * The universal providers' status map. The parcel app files every scan a
 * universal provider relays under the carrier `unknown`, and no carrier map
 * stands behind those scans: the reading the providers give one is their map.
 * That is a 17TRACK sub-status where it outranks the wording
 * (`seventeentrack/status.ts`), else the wording rules every provider
 * applies (`classifyEvent`: their own vocabulary around the shared language
 * rules). A stage a provider declares and a UPU event code it maps are
 * `carrier_map`, so their scans never reach the app's review. Wording no rule
 * reads has no stage. Notices that are not scans, detail lines and headings,
 * and scans whose wording alone cannot settle a step are left out on purpose,
 * each with the reason.
 */
import { CHRONOPOST_NOTIFICATION } from '../carriers/chronopost/status.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../core/status/statusMap.js';
import { chineseStageUnderRound, endCodeOnJourney, failureCodeBeforeLastMile, movingCodeAtPickupPoint, returnLeg, roundCodeOnFailedAttempt, roundCodeOnLineHaul, seaForecastOnRoundCode,
  subStatusStage, transitCodeBeforeCollection } from './seventeentrack/status.js';
import { classifyEvent, eventStage, foreignEvent, isMessageRow, LAST_MILE_NUMBER, LOCAL_POST_NUMBER, relayedRowLeftOut, withoutEcho } from './shared/result.js';

/** Relayed wording that names no step of its own, and why: the app's review closes it as left out. */
const NO_STEP: ReadonlyArray<readonly [wording: string, note: string]> = [
  // Notices the providers drop before they reach a history (`isNotice`), seen before they did.
  ['a preferred drop-off location was booked for the shipment', "A provider's note of a drop-off place the recipient booked: not a scan."],
  ['a desired day for delivery has been booked', "Postal Ninja's note of a delivery day the recipient booked with Hermes, which Hermes keeps out of its history: not a scan."],
  ['a desired paketshop has been booked for the shipment', "A provider's note of a PaketShop the recipient booked with Hermes, which Hermes keeps out of its history: not a scan."],
  ['track sendcloud shipment by tapping the button', "A provider's prompt to track on Sendcloud's site: not a scan."],
  ['suppress', "GlobalPost's internal flag on a row, as Ship24 relays it, which GlobalPost's own map leaves out too: not a scan."],
  ['shipment parameters updated', "Postal Ninja's note that the shipment's details changed: not a scan."],
  ['tracking number must contain only capital letters and digits. please check that tracking number is correct.',
    "a provider's check of the number's characters: not a scan."],
  ['keine weiteren details erforderlich', "DHL's detail line saying no further details are required, as a provider relays it: not a scan."],
  // MailAmericas' tax ID checks (its SM codes, left out of its own map), as a provider relays them.
  ['tax id. form received', "MailAmericas' tax ID check as a provider relays it: the parcel moves on whatever it says."],
  ['tax id. address not found', "MailAmericas' tax ID check as a provider relays it: the parcel moves on whatever it says."],
  ['buyer info. tax id ok', "MailAmericas' tax ID check as a provider relays it: the parcel moves on whatever it says."],
  ['buyer info. tn validation ok', "MailAmericas' tax ID check as a provider relays it: the parcel moves on whatever it says."],
  ['zipcode validation', "SkyPostal's check of the postcode, as a provider relays it in the second of the order data and before Miami has the parcel: not a scan."],
  // An ocean line's schedule and paperwork, as Ship24 relays them beside the vessel's departure and arrival.
  ['customer documentation cut-off', "An ocean line's deadline for the shipper's documents, dated when it is due: no scan, and the providers leave it out."],
  ['all import documents received', "An ocean line's record that the import paperwork arrived, while the cargo was at sea: it moves nothing, so it keeps the stage the parcel already had."],
  // An air freight forwarder's paperwork and forecasts, as Ship24 relays them beside its pickup and the flight.
  ['all export documents received', "An air freight forwarder's record that the export paperwork arrived, before the freight was collected: it moves nothing, so it keeps the stage the parcel already had."],
  ['estimated pick up date', "An air freight forwarder's forecast of the collection, relayed without its date before the collection itself: it moves nothing, so it keeps the stage the parcel already had."],
  ['broker notified', "An air freight forwarder's notice to the customs broker, in the minute after the customs entry: not a scan, so it keeps the stage the parcel already had."],
  // Detail lines that sit beside different scans, headings, and a code relayed without its wording.
  ['filiale / agentur', 'A German detail line that sits beside different scans: no step of its own.'],
  ['packstation', 'A detail line naming a Packstation, before the parcel was collected: no step of its own.'],
  ['benachrichtigt', 'A German note that someone was notified, without saying of what: no step of its own.'],
  ['receiver notified', 'A note that the receiver was notified, after the terminal scans, of a delivery to come or of a parcel waiting at a service point: the wording does not say which.'],
  ['address updated', "Cainiao's note of a changed address, at the minute of a failed attempt, as Ship24 relays it without its code: it moves nothing, so it keeps the stage the parcel already had."],
  ['in progress', 'A heading that names no step.'],
  ['delivery in progress', "GEODIS's round, which is read once the parcel is known to be GEODIS's: lines from China write the words when the delivering network takes the parcel over, days before its round."],
  ['on going', "GEODIS's heading for a shipment on its way, as a provider relays it, which GEODIS's own map reads: the words alone name no step."],
  ['on-going', "The same heading, hyphenated."],
  ['handled', "GEODIS's scan at an agency, as a provider relays it, which GEODIS's own map reads: the word alone does not say by whom or on which leg."],
  ['quick pickup', "SF Express's collection: from the sender, or from a line's warehouse on the way, as CJ's and JS Express's: the wording does not say which."],
  ['you can view the recipient information in the "waybill data" section on the official website.',
    "Alibaba.com's pointer to the recipient's details on its own site, as a provider relays it beside the line warehouse's signature: not a scan."],
  ['在官网“运单资料”，可查看签收人信息',
    "The same pointer in Alibaba.com's Chinese, which a provider relays untranslated beside the English: not a scan."],
  ['information', 'A heading, as Ship24 relays it for Asendia parcels, that names no step.'],
  ['sms alert for the addressee - consignment delivery date.', "Česká pošta's text message to the recipient, as aggregators relay it: not a scan."],
  ['email alert for the addressee - consignment delivery date.', "Česká pošta's email to the recipient, as aggregators relay it: not a scan."],
  ['we have not received the recipient’s phone number', "Posti's notification tool noting it has no phone number to notify the recipient by: not a scan."],
  ['we sent the recipient a letter about the item', "Posti's notification tool noting it wrote to the recipient: not a scan."],
  ['delivery cannot be changed', "PostNL's note, as a provider relays it, that the delivery can no longer be changed: not a scan."],
  ['change address and delivery date', "CTT Express's offer to change the delivery address and day, as a provider relays it after the shipment scan; CTT's own history has no such scan: not a scan."],
  ['cambio dirección y fecha de entrega', "The same offer in CTT Express's Spanish, as Ship24 relays it between the shipment scan and the round: not a scan."],
  ['preferred day ordered.', "DHL's note of a delivery day the recipient booked, as Ship24 relays it: not a scan."],
  ['scheduled delivery updated — we have worked with the shipper to schedule your delivery',
    "FedEx's notice that the delivery day moved, with no scan of its own, as a provider relays it: FedEx's own map leaves it out too."],
  ['scheduled delivery updated, we have worked with the shipper to schedule your delivery',
    "FedEx's notice that the delivery day moved, its dash relayed as a comma: no scan of its own, and FedEx's own map leaves it out too."],
  ['delivery may take longer because of bad weather', "China Post's notice that the weather may delay the item, translated by 17TRACK: not a scan."],
  ['delivery instructions added', "A note that the recipient left delivery instructions, as Apple Express logs it and a provider relays it: not a scan."],
  ['delivery instructions are provided by the recipient.', "The delivering carrier's record that the recipient gave delivery instructions, as a provider relays it: not a scan."],
  ['we have received the authority to leave your parcel without a signature.',
    "A note of the recipient's authority to leave the parcel without a signature, as a provider relays it: not a scan."],
  ['the recipient has selected a retail outlet as the new delivery address.', "DHL's note of a retail outlet the recipient chose for the delivery, as Ship24 relays it: a choice, not a movement."],
  ['the recipient has selected a packstation as the new delivery address', "DHL's note of a Packstation the recipient chose for the delivery, relayed without its full stop: a choice, not a movement."],
  ['the shipment item will be delivered according to arrangement with the recipient.', "PostNord's note of a delivery agreed with the recipient, as a provider relays it: an arrangement, not a movement."],
  ['suggested delivery time.', "PostNord's proposal of a delivery time to the recipient, as a provider relays it: not a scan."],
  ['information to the driver added by the recipient.', "PostNord's record of the recipient's word to the driver, as a provider relays it: not a scan."],
  ['pios notice', "PostNL's notice, as a provider relays it beside its receipt of the shipment, without its content: no step of its own."],
  ['update on your parcel', 'A heading that names no step.'],
  ['carrier update', "Cainiao's placeholder wording, which a provider relays for its notices and its transit sorting centers' scans alike: it names no movement."],
  ['update from carrier', "The same placeholder in Postal Ninja's words: it names no movement."],
  // Scans whose wording alone cannot settle the step: who received the parcel, which side shipped or
  // released it, whether a driver collects or delivers, or which forwarder's warehouse scanned it.
  ['item received', 'A bare receipt that names no receiver: the wording alone names no step.'],
  ['received by carrier', "A carrier's receipt that names neither the carrier nor the leg: Postal Ninja reads a line's first, the parcel in hand, as the acceptance, and the providers a line carrier's from a warehouse as transit. Its stage depends on the scans before it."],
  ['import cancelled', "An import stopped, as Ship24 relays UPU's EDX: the destination's refusal, as Omniva's and Kazpost's maps read it, or CTT's voiding of an arrival scan recorded a second earlier. The wording alone does not say which."],
  ['import terminated', "UPU's EDX in its own words, as Ship24 relays it: the destination's refusal, as Omniva's and Kazpost's maps read it, or CTT's voiding of an arrival scan recorded a second earlier. The wording alone does not say which."],
  ['received.', 'A bare receipt that names no receiver: a store, a centre or a carrier.'],
  ['received', 'A bare receipt that names no receiver: a store, a centre or a carrier.'],
  ['package received', 'A bare receipt that names no receiver: a store, a centre or a carrier.'],
  ['encoded', "A bare encoding: a DHL eCommerce facility's between its receipt and its bag, as a provider relays it, an order's data entered elsewhere."],
  ['received shipment', "A bare receipt that names no receiver: UBI Smart Parcel's own intake in its words, a centre's elsewhere."],
  ['shipped', "A dispatch that does not say whether the seller or a carrier sent the parcel on."],
  ['package shipped', "A dispatch that does not say whether the seller or a carrier sent the parcel on. A provider's relay of Morocco Post's under that name is read by Barid Al-Maghrib's map."],
  ['released', 'A release that does not say from customs or from a hold.'],
  ['driver assigned', 'A driver assigned, to a collection or to a delivery round: the wording does not say which.'],
  ['pickup', "A bare pickup: a carrier collecting from the sender, a recipient collecting, or a container picked up at its place of receipt, as a provider relays an ocean line's: the wording alone does not say which."],
  ['the pick-up task has been cancelled.', "iMile's cancelled collection task, between two pickup-driver assignments, as Ship24 relays it: iMile's own map leaves it without a stage, since the collection follows."],
  ['from one of our operators', "Poste Italiane's acceptance (\"Presa in carico da un nostro operatore\") as a provider relays it, without its verb: the wording alone names no step."],
  ['da un nostro operatore', "The same acceptance in Poste Italiane's Italian, as Ship24 relays it without the label before it: the wording alone names no step."],
  ['on date', "Poste Italiane's \"in data\", the end of a movement's sentence under its milestone, as a provider relays it translated: the wording alone names no step."],
  ['parcel is with the driver', 'A parcel with a driver, collected or out for delivery: the wording does not say which.'],
  ['not received from retailer', 'A hand-over from the retailer that has not happened: no step was taken.'],
  // Paack's labels, in French as a provider relays them for a French lookup.
  ['conducteur assigné', 'A driver assigned, in French, to a collection or to a delivery round: the wording does not say which.'],
  ['en cours', 'A heading, in French, that names no step.'],
  ['non reçu du détaillant', 'A hand-over from the retailer that has not happened, in French: no step was taken.'],
  ['a été reprogrammé', 'A delivery rescheduled, in French, after a round or a pickup point that could not take the parcel: the wording does not say which.'],
  ['livraison reprogrammée', 'A delivery day moved, in French: a notice, not a scan.'],
  ['votre date de livraison a été avancée.', 'A delivery day brought forward, in French: a notice, not a scan.'],
  ['delivery updated, your package may be late- local delivery restrictions', "FedEx's notice that local delivery restrictions may delay the parcel, its status and details joined by a comma as Ship24 relays them: no scan of its own, and FedEx's own lookup keeps the newest scan's stage under it."],
  ['pickup document attached', 'A document attached to a collection, before or after it: no step of its own.'],
  ['delivery branch. rescheduling', 'A delivery rescheduled at the branch, before a new round or a collection: the wording does not say which.'],
  ['parcel to be taken to a yodel store', "A Yodel store hand-over that can be the sender's drop-off or a parcel sent for collection."],
  ['the parcel has reached the parcelshop', "GLS's ParcelShop scan as Postal Ninja relays it: the sender's drop-off or a parcel waiting for collection. A provider's result reads it by the carrier scans around it."],
  ['the parcel has reached the parcelshop.', "GLS's ParcelShop scan as a provider relays it, with its full stop: the sender's drop-off or a parcel waiting for collection. A provider's result reads it by the carrier scans around it."],
  ['barcode scanning', "A Shenzhen forwarder's warehouse scan that First Line reads as its intake and PFC Express as transit: the wording names neither."],
  ['packaged', "A forwarder's packing, or a seller's: the wording does not say whose."],
  // A warehouse's order steps, as Ship24 relays them beside the order's creation and before any carrier's scan.
  ['packed', "An order packed, by a shop's warehouse or a forwarder's: the wording does not say whose."],
  ['pack start', "An order's packing begun, by a shop's warehouse or a forwarder's: the wording does not say whose."],
  ['invoiced', 'An order invoiced: a billing step, not a scan.'],
  ['ready for dispatch', "A parcel made ready to go, by a shop before any carrier has it or by a carrier on its way: the wording does not say whose."],
  ['prepared for dispatch', "A parcel prepared to go, by a shop before any carrier has it or by a carrier on its way: the wording does not say whose."],
  ['returns', "A bare returns scan: a courier bringing the parcel back to its depot after a round, as BUFFALO's between two rounds, or a return to the sender: the wording does not say which."],
  ['returned not verified', "A courier's trip back at its depot without a delivery, as BUFFALO's local courier's between two trips, or a parcel returned to its sender: the wording does not say which."],
  ['returns process instruction', "A courier's instruction for a parcel back from a round undelivered, as a provider relays it on BUFFALO's parcels before the next trip: it moves nothing."],
  ['pod scanned', "A proof of delivery scanned at the courier's depot, as a provider relays it on BUFFALO's parcels hours after the delivery or the return to the sender it proves: paperwork, not a scan of the parcel."],
  ['exceptional parcel returned', "A forwarder's line, relayed between export and import clearance for parcels that went on to the last-mile carrier: the wording does not say what went back, or where."],
  ['common pracel status', 'A placeholder relayed beside Poczta Polska\'s scans, misspelt as it comes: it names no step.'],
  // Charges, paperwork and notices, as a provider relays them between scans.
  ['fuel surcharge', 'A fuel surcharge line between two scans: a charge, not a scan.'],
  ['pay_online', "A Chinese consolidator's code for the freight paid online, between its centre's weighing and dispatch: a payment, not a scan."],
  ['shipping paid online', "The same payment in the words results show for the code: not a scan."],
  ['center_charge_confirm_success', "A Chinese consolidator's code for the freight charge confirmed, in the minute of its centre's dispatch: a payment, not a scan."],
  ['shipping charge confirmed', "The same confirmation in the words results show for the code: not a scan."],
  ['confirm', "A Chinese consolidator's key for the order confirmed, in the minute its freight is paid: paperwork, not a scan."],
  ['line_order_confirm_success', "A Chinese consolidator's code for the line's order confirmed, in the minute of its centre's dispatch: paperwork, not a scan."],
  ['order confirmed by the shipping line', "The same confirmation in the words results show for the code: not a scan."],
  ['parcel manifested to carrier', "A forwarder's manifest of the parcel to the next carrier, after its own transit scans: data sent, not a scan."],
  ['consignee notified', "An air cargo line's notice to the consignee, in the minute of its arrival at the terminal: not a scan."],
  ['ticket created', 'A support ticket opened about the parcel, relayed between its scans: not a scan, so it keeps the stage the parcel already had.'],
  ['reprint label', 'A label printed again, minutes after the origin hub took the parcel in: paperwork, not a scan.'],
  ['delivery instructions are provided by the recipient', "The delivering carrier's record that the recipient gave delivery instructions, without its full stop: not a scan."],
  ['change to new delivery date', 'A new delivery date recorded between transit scans: a notice, not a scan.'],
  ['next day delivery for the delivery date that has expired', 'A delivery moved to the next day after the planned one passed: a notice, not a scan.'],
  ['entrega dia siguiente por fecha de compromiso expirada', "The same move in CTT Express's Spanish, as Ship24 relays it before the round: a notice, not a scan."],
  ['te hemos enviado un sms al número de teléfono registrado en el pedido',
    "Zeleris's text message to the recipient after a round, as Postal Ninja relays it without its full stop and as Zeleris's own map reads it: not a scan."],
  ['udostępnienie epo', "Poczta Polska making its electronic proof of delivery available, beside the delivery scan: not a scan of its own."],
  // Holds, forecasts and bookings, as providers relay them between scans.
  ['hold at location', "FedEx International Connect's parcel held at Canada's customs, in the minute it is presented and before its release: the hold moves nothing."],
  ['item being held by carrier', "The same hold at Canada's customs in Ship24's words: it moves nothing."],
  ['your parcel will be delivered to your chosen inpost locker. we will send you a collection code when your parcel can be collected',
    "InPost's notice of the locker the recipient chose, before the parcel's first scan: a delivery to come, not a scan."],
  ['estimated delivery date', "A delivery estimate without its date, as a provider relays it between a DPD parcel's warehouse and its hub: not a scan, and the providers leave it out."],
  ['expected by', "TForce Logistics' estimate of the delivery, relayed as a scan at the hour estimated: not a scan, and the providers leave it out."],
  ['estimated pickup', 'A forecast of the collection, relayed without its date: not a scan.'],
  ['delivery expected today', "A delivery forecast for the day, before the round: not a scan."],
  ['delivery postponed, delivery date changed', "DHL's note that the delivery day moved, as Track123 relays it in the minute the hub plans the delivery: not a scan."],
  ['delivery postponed', "GEODIS's note that the delivery day moved, as a provider relays it: not a scan of its own."],
  ['pickup exception: the delivery time has been changed with customer approval.',
    "SF Express's note that its collection from the sender moved to another time, as a provider relays it for an Alibaba.com parcel: a new time, not a scan."],
  ['airline handover exception', "A forwarder's hand-over to the airline that did not go through, between its warehouse and the sorting facility that handled the parcel the next day: no step was taken."],
  ['routing change made', "A change to the parcel's route, recorded in the minute of its order data: not a scan."],
  ['a routing change has been made', "The same record of Israel Post's in Postal Ninja's words: not a scan."],
  ['not started', 'A heading for a step that has not begun.'],
  // Scans whose wording does not say which side, which leg or whose step it is.
  ['collection', "A bare collection: a carrier's from the sender, as SkyNet's and Morning Global's, or a local carrier's at the destination port, as Yanwen's."],
  ['pickup scheduled', "A pickup booked: a carrier's from the sender, as DTDC's, or the recipient's collection after a missed delivery: the wording does not say which."],
  ['carrier received', "A bare receipt by a carrier, as Thailand Post's of an airline: the wording names neither the carrier nor the leg."],
  ['recepción de envio', "A bare receipt in Spanish, as Correo Uruguayo's at each office after its acceptance: the wording does not say which leg."],
  ['item received at', 'A receipt whose place is cut: the wording does not say at the origin or the destination.'],
  ['ready to ship', "A parcel ready to go, by a shop before any carrier has it or by a carrier such as Rincos at the airport: the wording does not say whose."],
  ['the package was sent', 'A dispatch that does not say whether the seller or a carrier sent the parcel on.'],
  ['reweighing', "A weighing in the minute of the post's acceptance, as Postal Ninja relays it: the wording does not say whether the post has taken the item in."],
  ['item at hermes shop', "Hermes's shop scan as relayed for an Austrian Post parcel: the sender's drop-off or a parcel waiting for its recipient, the wording does not say which."],
  ['package not received', "A parcel missing from a hand-over, as SkyPostal's own map reads it by its code: the wording alone does not say who expected it, the carrier from the shop or the next office."],
  ['custom return', "Customs giving an item back to China Post, on its way out in the same minute, or sending it back to its sender: the wording does not say which."],
  ['принято почтовое отправление', "A post's receipt in Russian, as Ship24 relays Kazpost's at the destination's customs office and other posts' at acceptance: the wording does not say which."],
  ['in data', "Poste Italiane's \"in data\", the end of a movement's sentence, as Ship24 relays it without the movement: it names no step."],
  ['new york city', "A place relayed without its scan: it names no step."],
];

// A carrier's receipt without a code (NO_STEP), which the providers read by the scans before it.
const RECEIVED_BY_CARRIER = /^received by carrier[.!]?$/;

// The US post's scan abroad, "Acceptance, POLAND": the providers know the country by its capitals (`foreignEvent`), which a
// review's lower-case wording has lost.
const abroadStage = (wording: string) => {
  const foreign = foreignEvent(wording.replace(/, [^,]+$/, (country) => country.toUpperCase()));
  return foreign && eventStage(foreign.wording);
};

/** Why a leg of a return is a gap (`returnLegsInTransit`). */
const RETURN_LEG = "A leg of a return 17TRACK files under the return's code, such as DHL's arrival at a parcel centre on the way back: in transit once a scan of the answer told the return, else the return itself, so its stage depends on the rest of the answer.";
/** Why a carrier's message to the recipient, or a change to the order, is a gap (`isMessageRow`). */
const MESSAGE = 'A message or a change to the order, not a scan, so it keeps the stage the parcel already had.';
/** Why a JS Express forecast 17TRACK files under the round's code is a gap (`seaForecastOnRoundCode`). */
const SEA_FORECAST = "JS Express's forecast of a sailing or an arrival at the port, filed by 17TRACK under the round's code: it moves nothing, so the parcel keeps the stage it already had.";

export const statusMap: CarrierStatusMap = {
  stage: (code, relayed) => {
    // The providers read a label that carries a copy of itself in brackets once.
    const wording = withoutEcho(relayed);
    if (!code && RECEIVED_BY_CARRIER.test(wording)) return undefined;
    // A message has no stage of its own, whatever code 17TRACK files it under, as its reading of the history has it.
    if (code && isMessageRow(wording)) return undefined;
    // A leg between offices 17TRACK files under the delivery round's code, as its own reading of the history does.
    if (code && (roundCodeOnLineHaul(code, wording) || endCodeOnJourney(code, wording))) return 'in_transit';
    if (code && roundCodeOnFailedAttempt(code, wording)) return 'failed_attempt';
    const underRound = code ? chineseStageUnderRound(code, wording) : undefined;
    if (underRound) return underRound;
    if (code && movingCodeAtPickupPoint(code, wording)) return 'ready_for_pickup';
    if (code && transitCodeBeforeCollection(code, wording)) return 'registered';
    if (code && failureCodeBeforeLastMile(code, wording)) return 'exception';
    const worded = eventStage(wording) ?? abroadStage(wording);
    if (code && returnLeg(code, worded)) return undefined;
    return (code ? subStatusStage(code, classifyEvent(wording).stage, wording) : undefined) ?? worded;
  },
  gaps: [{
    wording: normalizeStatusWording(CHRONOPOST_NOTIFICATION),
    note: "Chronopost's notice to the recipient, relayed as it is: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: normalizeStatusWording(`${CHRONOPOST_NOTIFICATION}. Type du message : Retard Média utilisé : E-mail`),
    note: "Chronopost's delay notice to the recipient with the message type and medium a provider appends, which the providers leave out: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'estimated delivery',
    note: 'A delivery estimate without its date: not a scan, so it keeps the stage the parcel already had.',
  }, {
    wording: 'recipient information updated',
    note: "A note that the recipient's details changed, after the local carrier's receipt: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'change of delivery address',
    note: "A new delivery address recorded, as a provider relays Huahan's: an address change moves nothing, so it keeps the stage the parcel already had.",
  }, {
    wording: 'last-mile delivery forecast',
    note: "Cainiao's order data sent ahead to the last-mile carrier, between its origin sorting scans: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'stocktaking delay',
    note: "A forwarder's stock count holding the parcel, as a provider relays it after the flight: it moves nothing, so it keeps the stage the parcel already had.",
  }, {
    wording: 'cargo handling delay',
    note: "A forwarder's ground handlers held up after the flight's arrival, as a provider relays it: it moves nothing, so it keeps the stage the parcel already had.",
  }, {
    wording: '地勤理货延误',
    note: "The same delay in a forwarder's Chinese, its ground handlers' stock count held up, as 17TRACK relays it after the flight: it moves nothing, so it keeps the stage the parcel already had.",
  }, {
    wording: 'en demora - el envío ha sufrido un retraso provocando una posible demora en la entrega.',
    note: "SEUR's delay notice as Ship24 relays it, group before wording: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'cambio nueva fecha de entrega',
    note: "CTT Express's customer service case recording a new delivery date, as 17TRACK relays it: a case is no scan, "
      + "and CTT Express's own adapter skips it, so it keeps the stage the parcel already had.",
  }, {
    wording: 'there has been a delay with your delivery',
    note: "DPD UK's delay notice, as a provider relays it, which DPD UK's own map reads as no scan: it keeps the stage the parcel already had, a missed delivery's among others.",
  }, {
    wording: 'forecast of last-mile delivery by carrier',
    note: "Cainiao's order data sent ahead to the last-mile carrier, in Postal Ninja's words: not a scan, so it keeps the stage the parcel already had.",
  }, {
    code: 'LAST_MILE_ASN_NOTIFY',
    note: "Cainiao's order data sent ahead to the last-mile carrier, relayed with Cainiao's code in any words: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'consignee notified: by email',
    note: "Colis Privé's note that it emailed the recipient, as a provider relays it: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'notification colis met : email',
    note: "Colis Privé's note in French that it emailed the recipient, as a provider relays it: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'the consignee was informed by mail about the delivery/pickup attempt.',
    note: "GLS's email to the recipient about a delivery or pickup attempt, as a provider relays it beside the attempt's own row: not a scan, so it keeps the stage the parcel already had.",
  }, ...['', '.'].map((stop) => ({
    wording: `the changed delivery option has been saved in the gls system and will be implemented as requested${stop}`,
    note: "GLS's record of the delivery option the recipient changed, as a provider relays it with or without its full stop and as GLS's own maps read it: not a scan, so it keeps the stage the parcel already had.",
  })), {
    wording: 'email notification',
    note: "DPD Poland's email to the recipient, as a provider relays it: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'sms notification',
    note: "DPD Poland's text message to the recipient, as a provider relays it: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'your package will be delivered to another pickup point. you will be informed of the address and hours by email.',
    note: "Colis Privé's notice of a delivery still to come at another pickup point, as a provider relays it: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'the collection of your parcel in the pickup parcelshop is scheduled',
    note: "DPD France's plan to fetch an uncollected parcel from the Pickup point, a week after it came there, as Track123 relays it: the parcel stays at the point until the driver takes it, so it keeps the stage the parcel already had.",
  }, {
    wording: 'your collection request has been registered',
    note: "DPD France's depot recording that plan, minutes later, as Track123 relays it: an order, not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'delivery request received',
    note: "Royal Mail's record of a redelivery the recipient asked for after a missed delivery, as Postal Ninja relays it: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'interactive delivery information',
    note: "DPD Portugal's interactive message to the recipient about the coming delivery (700), as Ship24 relays it: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'reminder to schedule redelivery of your item',
    note: "USPS's reminder to book a redelivery, sent days after its notice of a missed delivery, as providers and forwarders relay it: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'information on delivery transmitted',
    note: "The delivery's details sent to the recipient, as a provider relays it for DHL parcels between the hub's sorting and the planned delivery: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'the recipient has been notified (e.g. via email) about delivery details and available services',
    note: "DHL's note that it told the recipient of the delivery's details and services, as a provider relays it for DHL parcels after the arrival at the destination gateway: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'the recipient has requested changes to the delivery process',
    note: "DHL's record of the recipient's order for the delivery, as Ship24 relays it before the parcel's arrival in the destination country: a wish, not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'der empfänger hat änderungen in der zustellung beauftragt',
    note: "DHL's record of the recipient's order for the delivery, as a provider relays it beside DHL's announcement of the shipment: a wish, not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'signature available',
    note: "A post's note that the recipient's signature can be seen, as a provider relays it in the minute of Canada Post's delivery: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'we are assigning the most suitable courier for your package, please hold on.',
    note: "SF Express's note that it is choosing the courier for the round, as a provider relays it between the service point's arrival and the hand-over to the courier: not a scan, so it keeps the stage the parcel already had.",
  }, {
    wording: 'shipment registered',
    note: "Paack's words for its order data, which its relayed vocabulary also gives a rescheduled delivery, and a registration a post can repeat in transit: "
      + 'the wording alone does not settle a step, so it keeps the stage the parcel already had.',
  }, {
    wording: 'pod available',
    note: "DPD's note that the proof of the scan before it, a delivery or a failed attempt, is available, as a provider relays it and YunExpress's map reads it: not a scan, so it keeps the stage the parcel already had.",
  }, ...['envío demorado', 'envío demorado -'].map((wording) => ({
    wording,
    note: "Paquetexpress's delay notice (EXL), as a provider relays it with or without its trailing hyphen and as Paquetexpress's map reads it: not a scan, so it keeps the stage the parcel already had.",
  })), ...NO_STEP.map(([wording, note]) => ({ wording, note }))],
  // USPS's closing of a customer's missing-mail search, which a provider follows with the place of the scan.
  gapNote: (code, wording) => {
    if (code !== null && seaForecastOnRoundCode(code, wording)) return SEA_FORECAST;
    if (code !== null) return returnLeg(code, eventStage(wording)) ? RETURN_LEG : isMessageRow(wording) ? MESSAGE : undefined;
    if (/^package research case closed(?:, [^,]{1,60}){0,2}$/.test(wording)) {
      return "USPS's closing of a customer's missing-mail search, as a provider relays it with a place: not a scan, so it keeps the stage the parcel already had.";
    }
    // A code relayed in place of a scan's wording, such as 110 or 4500.
    if (/^\d{1,6}$/.test(wording)) return "A bare code relayed in place of a scan's wording: it names no step.";
    // A tracking feed's system note that it resumed the parcel's events after too many came in, with their count.
    if (/^turning event back on; connect issue \(too many \d{1,5} events\) has been resolved\.?$/.test(wording)) {
      return "A tracking feed's system note that it resumed the parcel's events after an overload: not a scan, so it keeps the stage the parcel already had.";
    }
    // A carrier's message to the recipient, or a change to the order.
    if (isMessageRow(wording)) return MESSAGE;
    if (LAST_MILE_NUMBER.test(wording)) {
      return "A line's record of the last-mile carrier's number for the parcel: not a scan, so it keeps the stage the parcel already had.";
    }
    // SFC's note of the last-mile carrier, its number for the parcel and its hotline, as a provider relays it.
    if (/^delivery notice ?\(last mile courier=.{1,300}\)$/.test(wording)) {
      return "A line's note of the last-mile carrier with its number and hotline, as a provider relays it: not a scan, so it keeps the stage the parcel already had.";
    }
    // Juxi Express's estimated departure in Spanish, as a provider relays it.
    if (/^hora estimada de salida \d{1,2}\/\d{1,2} \d{1,2}:\d{2}$/.test(wording)) {
      return "A flight's estimated departure, in Spanish: a forecast, not a scan, so it keeps the stage the parcel already had.";
    }
    // USPS's delay notice for the weather, with the town after it, as USPS's own map reads it.
    if (/^delivery delay, local weather issue(?:, .{1,60})?$/.test(wording)) {
      return "USPS's notice that local weather delays the delivery: not a scan, so it keeps the stage the parcel already had.";
    }
    if (LOCAL_POST_NUMBER.test(wording)) {
      return "A provider's note of the local post's number for the parcel: not a scan, so it keeps the stage the parcel already had.";
    }
    // Hermes's record that the recipient booked delivery to another address, which the parcel, or its luggage service's
    // luggage, is redirected to, as Postal Ninja relays it in German or English.
    if (/^für die lieferung wurde die zustellung an eine wunschadresse gebucht\. (?:die sendung|das gep(?:ä|a)ck) wird dorthin umgeleitet\.?$|^for the delivery, delivery to a desired address was booked\. the (?:shipment|parcel|package|luggage) will be redirected there\.?$/.test(wording)) {
      return "Hermes's note of a delivery address the recipient booked, which the parcel is redirected to, as Postal Ninja relays it: not a scan, so it keeps the stage the parcel already had.";
    }
    // A delivery booked for a date, as a provider relays it with the date after "Info:".
    if (/^information - booking \(scheduled delivery date\)\. info: ?\S.{0,80}$/.test(wording)) {
      return 'A delivery booked for a date, as a provider relays it: a booking, not a scan, so it keeps the stage the parcel already had.';
    }
    // DPD's notice of the delivery's hour, as Ship24 relays it from a DPD network, which DPD UK's map reads as a notice.
    if (/^a notification has been sent to advise you when the delivery will take place(?: between \d{1,2}:\d{2} and \d{1,2}:\d{2})?\.?$/.test(wording)) {
      return "DPD's notice of the delivery's hour, as Ship24 relays it: not a scan, so it keeps the stage the parcel already had.";
    }
    // DPD UK's notice of the other day the recipient asked for, as Ship24 relays it, which DPD UK's map reads as a notice.
    if (/^the parcel will now be delivered on an alternative date as requested\.?$/.test(wording)) {
      return "DPD UK's notice of another delivery day the recipient asked for, as Ship24 relays it: not a scan, so it keeps the stage the parcel already had.";
    }
    // Chunghwa Post's expected arrival in the destination country ("預計抵達寄達國"), as a provider relays it.
    if (/^[预預][计計]抵[达達][寄][达達][国國]$/.test(wording)) {
      return "Chunghwa Post's expected arrival in the destination country, as a provider relays it: a forecast, not a scan, so it keeps the stage the parcel already had.";
    }
    // Alibaba.com's first leg, whose steps are read once the parcel is known to be Alibaba.com's (core/status/scoped.ts).
    if (/^(?:courier information is expected to be provided at \d{1,2}:\d{2} on \d{4}-\d{2}-\d{2}|carrier_pickup|first mile pickup: (?:carrier starts delivery|a courier has been assigned to pick up the goods\..{0,200}))$/.test(wording)) {
      return "A step of Alibaba.com's first leg, from the supplier to the line's warehouse, which is read once the parcel is known to be Alibaba.com's: the words alone could be another carrier's round.";
    }
    // GEODIS's planned delivery with its day, as a provider relays it.
    if (/^scheduled delivery\. estimated delivery date: \S{1,12}$/.test(wording)) {
      return "GEODIS's planned delivery with its day, as a provider relays it: a forecast, not a scan, so it keeps the stage the parcel already had.";
    }
    // An air waybill booked on a flight, before the cargo is on hand, as a provider relays it with the flight's number.
    if (/^booked\. flight [a-z0-9]{2}\s?\d{1,4}[a-z]?$/.test(wording)) {
      return "An air waybill booked on a flight, before the cargo is on hand: a booking, not a scan, so it keeps the stage the parcel already had.";
    }
    // A delivery planned for a weekday, as a provider relays DPD's French "Livraison prévue lundi prochain".
    if (/^livraison prévue (?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche) prochain$/.test(wording)) {
      return 'A delivery planned for a weekday: a forecast, not a scan, so it keeps the stage the parcel already had.';
    }
    // Shadowfax's note that the order's destination pin code was changed, with the new one, as Ship24 relays it.
    if (/^pin ?code of the destination updated to \d{6}\.?$/.test(wording)) {
      return "Shadowfax's note that the order's destination pin code was changed, as Ship24 relays it: a change to the order, not a scan, so it keeps the stage the parcel already had.";
    }
    // Rows recorded before the providers left them out.
    return relayedRowLeftOut(wording)
      ? 'A notice, a flight or schedule still to come, a bare time or a label without words, which the providers leave out of a history: not a scan, so it keeps the stage the parcel already had.'
      : undefined;
  },
};
