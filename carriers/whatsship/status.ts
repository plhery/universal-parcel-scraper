import { TRANSPORT_FORECAST, transportForecast } from '../../core/status/forecast.js';
import { languageStageStatus, type ClassifiedStatus, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

const STAGES: ReadonlyMap<string, Stage> = new Map([
  ['ORDER_CREATION', 'registered'],
  ['FIRST_MILE_ARRIVE', 'accepted'],
  ['FIRST_MILE_DEPART', 'in_transit'],
  ['DEPART_CONFIRM_OC', 'in_transit'],
  // Export customs in the country of origin, before the flight, and its clearance done, whose code has come
  // with spaces; the underscored form, like every other code, is read the same.
  ['ARRIVE_ORIN_CUSTOMS', 'in_transit'],
  ['EXPORT CUSTOMS COMPLETE', 'in_transit'],
  ['EXPORT_CUSTOMS_COMPLETE', 'in_transit'],
  ['ARRIVE_CONFIRM_OC', 'in_transit'],
  ['MAIN_LINE_DEPART', 'in_transit'],
  ['MAIN_LINE_ARRIVE', 'in_transit'],
  ['CUSTOMS_PROCESSING', 'customs'],
  ['CUSTOMS_COMPLETE', 'in_transit'],
  ['IN_TRANSIT', 'in_transit'],
  ['IN_TRANSIT_CARRIER', 'in_transit'],
  // "Delivered to local carrier" is a handoff, before final delivery.
  ['TRANSITHUB_ARRIVE', 'in_transit'],
  // The sort facilities on the way, before and after the flight.
  ['TRANSIT_IN', 'in_transit'],
  ['TRANSIT_OUT', 'in_transit'],
  // The parcel collected from the cargo terminal after the landing, then the customs broker's warehouse taking it in,
  // before its clearance starts.
  ['PICKUP_CARGO_TERMINAL', 'in_transit'],
  ['INBOUND_CCA', 'in_transit'],
  // The parcel ready to leave the facility after its import clearance.
  ['READY_FOR_OUTBOUND', 'in_transit'],
  // The delivering post taking the parcel over from the line, days after the flight, and its round that failed.
  ['CARRIER_PICKUP', 'in_transit'],
  ['DELIVERY_FAILURE', 'failed_attempt'],
  // The parcel waiting at a pickup point for the recipient.
  ['AWAITING_PICKUP', 'ready_for_pickup'],
]);

// Rows under the catch-all code OTHER, by their wording: the sender's dispatch to the origin facility and its booking,
// both before the facility's first scan.
const OTHER_WORDINGS: ReadonlyMap<string, Stage> = new Map(([
  ['sender goods issue', 'registered'],
  ['the booking of the delivery is completed.', 'registered'],
  // The last mile receiving the parcel, and USPS's own line between two facilities.
  ['received', 'in_transit'],
  ['in transit to next facility', 'in_transit'],
] as const).map(([wording, stage]) => [normalizeStatusWording(wording), stage] as const));

// The partner feed WhatsShip relays without node codes, such as YunExpress's, by its wording. Its own status
// number agrees: 10 for the order data, 20 for the rows that move the parcel.
const CODELESS: ReadonlyMap<string, Stage> = new Map(([
  ['shipment information received', 'registered'],
  ['shipment information received.', 'registered'],
  ['shipping label created', 'registered'],
  // The collection from the sender, then the facility's arrival and, in the same minute, its transit point's receipt.
  ['picked up', 'accepted'],
  ['package has been picked up', 'accepted'],
  ['shipment arrived at facility', 'in_transit'],
  ['consignment received at transit point', 'in_transit'],
  ['sent to next destination', 'in_transit'],
  ['the goods have been sent to the next station', 'in_transit'],
  ['shipment processing at facility.', 'in_transit'],
  // Its way from the facility to the flight: the departure, the packing for the next stop, the road within the country,
  // the export release, the clearance done on the way to the airport and the flight's departure.
  ['shipment departed from facility', 'in_transit'],
  ['shipment packed and sent to next destination', 'in_transit'],
  ['the shipment is in domestic transit', 'in_transit'],
  ['export released', 'in_transit'],
  ['the shipment has cleared customs and is en route to the airport', 'in_transit'],
  ['flight departed', 'in_transit'],
  // Then its import clearance, under way and done, and GOFO's scans in the United States, copied: the hub's arrival, the
  // loading for the next site and the hub's departure.
  ['under clearance', 'customs'],
  ['destination country customs clearance completed', 'in_transit'],
  ['arrived at gofo regional hub', 'in_transit'],
  ['loaded on vehicle', 'in_transit'],
  // SwiftX's there: the hub that takes the parcel over, the one that sends it on, and the warehouse the round leaves from.
  ['arrived at origin hub', 'in_transit'],
  ['departed destination hub', 'in_transit'],
  ['arrived at warehouse', 'in_transit'],
  // iMile's receipt at its first centre in the destination country and its arrival scan there, copied without the centre's name.
  ['received.', 'in_transit'],
  ['arrived.', 'in_transit'],
  // Another line's rows, in the words JCH's tracker gives the same steps: the order, the collection, the sorting centre in
  // China, the way to the airport, the export release, a flight with a landing on the way, the cargo handler's notice, the
  // customs warehouse with the import clearance, and the hand-over to come.
  ['your package is being prepared by the sender and will be handed over to us soon', 'registered'],
  ['item has been collected', 'accepted'],
  ['item inbound in sorting center.', 'in_transit'],
  ['item outbound in sorting center.', 'in_transit'],
  ['item departed from origin.', 'in_transit'],
  ['arrive at transit center', 'in_transit'],
  ['arrive at international airport to abroad', 'in_transit'],
  ['released from export customs', 'in_transit'],
  ['item flight departure', 'in_transit'],
  ['initial landing', 'in_transit'],
  ['connecting flights flight takeoff', 'in_transit'],
  ['item flight landing', 'in_transit'],
  ['noa-notification of arrival from gha', 'in_transit'],
  ['inbound to customs temporary warehouse', 'customs'],
  // The cargo tallied there, days after a clearance and a hand-over the line had already announced: still in the customs warehouse.
  ['the cargo is being counted in the customs warehouse.', 'customs'],
  ['released from import customs', 'in_transit'],
  ['prepared for last mile handover', 'in_transit'],
  ['delivery to local courier', 'in_transit'],
  // GOFO's sorting centre in France, taking the parcel over after that hand-over, sending it on, and the depot of the round.
  ['arrived at sorting center', 'in_transit'],
  ['arrived at the sorting center', 'in_transit'],
  // The Dutch one sending the parcel on, then its depot near the recipient, the sorting for the round and the round.
  ['departed from the sorting center', 'in_transit'],
  ['arrived in your region', 'in_transit'],
  ['preparing for delivery', 'in_transit'],
  ['out for delivery with the courier', 'out_for_delivery'],
  ['the package left sorting center', 'in_transit'],
  ['arrived at gofo regional destination facility', 'in_transit'],
  ['departed gofo regional hub', 'in_transit'],
  // The order rows of a feed numbered G26 and 950: the order's data, then the courier's collection from the sender.
  ['order information has been received.', 'registered'],
  ['quick pick-up', 'accepted'],
  // Its check-in at the operation center after the collection, numbered G21.
  ['operation center check-in', 'in_transit'],
  // Then its loading for the next station, numbered 30, at the place it names in brackets, read as an ellipsis:
  // "[ EXAMPLE BUSINESS POINT, , ] Express Has Been Loaded and Ready to Be Sent to the next Station."
  ['[…] express has been loaded and ready to be sent to the next station.', 'in_transit'],
  // The same row under the destination country's code, with an article: "[UK] The Express Has Been Loaded …".
  ['[…] the express has been loaded and ready to be sent to the next station.', 'in_transit'],
  // Its arrival at the next site, numbered 31, unloaded from the truck, worded with or without "Delivery". The site
  // in brackets can be a customs declaration group at the port of export: the parcel reaching it, not a clearance.
  ['[…] express delivery arrived at the site and is on truck unloading.', 'in_transit'],
  ['[…] express arrived at the site and is on truck unloading.', 'in_transit'],
  // Its flight's departure, numbered 105, named after the same customs declaration group at the port of export
  // ("[ EXAMPLE PORT CUSTOMS DECLARATION EXPRESS GROUP, , ] Flight Departure"): the parcel on its way, not a clearance.
  ['[…] flight departure', 'in_transit'],
  // Its landing, numbered 106, named after the destination airport's handling team ("[ EXAMPLE AIRFREIGHT TEAM, GB] Flight
  // Landing"): the parcel on its way, before the import clearance.
  ['[…] flight landing', 'in_transit'],
  // Its transfer on the way, numbered 649, the destination country's code in brackets: "[UK] Express Transfer, …".
  ['[…] express transfer, please wait patiently', 'in_transit'],
  // Its bare move on, numbered 208, at the minute of its arrival at the next site.
  ['in transit', 'in_transit'],
  // Its customs declaration under way, numbered G34, and its clearance, numbered 605, at the airport in brackets.
  ['customs declaration begins', 'customs'],
  ['[…] customs clearance is in progress, please wait patiently', 'customs'],
  // Its delivery round, numbered 204, the destination country's code in brackets ("[GB] on Delivery"), and the
  // recipient's signature, numbered 80, hours after a round: the delivery.
  ['[…] on delivery', 'out_for_delivery'],
  ['signed', 'delivered'],
  // A feed dated with a space and no offset: the warehouse's first scan of the parcel after the order data, then its
  // dispatch and the wait for a flight, before the airport's own rows.
  ['scanned in warehouse', 'accepted'],
  ['the package is ready for shipped out', 'in_transit'],
  ['waiting for flight loading information', 'in_transit'],
  // The same feed's airport leg, in another wording: the hub before the airport, the loading, the departure and the
  // landing.
  ['arrived at departure transport hub', 'in_transit'],
  ['the cargo has been loaded', 'in_transit'],
  ['leaving the originating airport', 'in_transit'],
  ['arrived at airport', 'in_transit'],
  // Then its import clearance: started, under way, done.
  ['start import customs clearance', 'customs'],
  ['customs clearance in progress', 'customs'],
  ['customs clearance completed', 'in_transit'],
  // Then the delivering courier's rows, as the feed words them: its receipt of the parcel, each move and sort between
  // its sites, and its round, which the courier's own tracking calls out for delivery at the same minute.
  ['delivery and reception', 'in_transit'],
  ['in transit at the destination', 'in_transit'],
  ['processing at sub facility', 'in_transit'],
  ['delivery outside', 'out_for_delivery'],
  // A round that did not deliver, the day after it went out.
  ['delivery failed', 'failed_attempt'],
  // The parcel back with its sender, two days after its way back began ("Returning to seller(…)", below).
  ['returned', 'returned'],
  // A line's warehouse rows after its forecast, before its departure scan, as First Line's and Meitongda's trackers word
  // them: the warehouse's first scan of the parcel, then its packing.
  ['barcode scanning', 'accepted'],
  ['packaged', 'in_transit'],
  // The same line's forecast before them, then its departure scan, its export clearance done, the hand-over to the
  // airline, the flight to the destination airport and its arrival there.
  ['forecast has been received', 'registered'],
  ['leaving scan', 'in_transit'],
  ['export customs declaration completed', 'in_transit'],
  ['hand over to airline', 'in_transit'],
  ['next stop, airport of destination', 'in_transit'],
  ['arrived at destination airport', 'in_transit'],
  // Its import clearance, started and done, the hand-over to the last mile, that carrier's processing center, then the
  // pickup point holding the parcel until the recipient collects it.
  ['the package is being submitted for customs clearance', 'customs'],
  ['the package has been cleared through customs', 'in_transit'],
  ['the package has been transferred to the service provider', 'in_transit'],
  ['the package is in transit', 'in_transit'],
  ['arrived processing center', 'in_transit'],
  ['arrived at pickup point', 'ready_for_pickup'],
  ['delivered', 'delivered'],
  // A sorting centre's feed in China, as Lianyu's: the centre sending the parcel on, then the export declaration done
  // before any flight, as "export customs declaration completed" above.
  ['parcel departure in sorting centre.', 'in_transit'],
  ['customs declaration completed', 'in_transit'],
  // The same feed's order and its data's receipt before the parcel moves, the centre's receipt and processing, and the
  // flight's arrival.
  ['order submitted.', 'registered'],
  ['electronic notification of order creation received.', 'registered'],
  ['parcel data received', 'registered'],
  ['parcel received at sorting centre.', 'in_transit'],
  ['parcel processed at sorting centre.', 'in_transit'],
  ['flight arrived', 'in_transit'],
  // The same line's transit facility sending the parcel on, after the export declaration.
  ['parcel departed from the transit facility', 'in_transit'],
  // Then its flight out.
  ['parcel is leaving airport, parcel leaving port', 'in_transit'],
  // The same line into the United States: the parcel's data filed again as the centre takes it in, a clearance done before
  // the transit facility, the airport after it, the customs broker taking the parcel in there, as INBOUND_CCA, and the
  // distribution centre sending it on and handing it over to USPS, whose scans follow, copied: its acceptance is a
  // hand-over on the way.
  ['parcel information received', 'registered'],
  ['custom clearance completed', 'in_transit'],
  ['parcel has arrived at the airport', 'in_transit'],
  ['customs clearance agent received the shipment in destination country.', 'in_transit'],
  ['depart from the destination distribution center.', 'in_transit'],
  ['in transit, cargo is handed over to delivery network.', 'in_transit'],
  ['accepted at usps facility', 'in_transit'],
  ['arrived at usps facility', 'in_transit'],
  ['departed usps facility', 'in_transit'],
  // A Dutch last mile's row beside its receipt of the parcel's data: it knows of the parcel and does not have it yet.
  ['shipment not yet received or processed', 'registered'],
  // JiaYou's line to Canada, in the words of JiaYou's own tracker: its warehouse in China, the airport there, the flight,
  // the border's approval of the parcel's data and Canada Post's notice of the sender's, both before the landing, then the
  // cargo terminal's notice, the collection there and the bonded warehouse before the clearance, and Canada Post's receipt of the parcel from customs, copied, as are
  // its plants' scans after JiaYou's hand-over.
  ['the package has arrived at the warehouse and scanning is complete', 'accepted'],
  ['the package has been sorted and sent from the warehouse', 'in_transit'],
  ['your parcel arrives at the airport of the country of origin', 'in_transit'],
  ["your parcel's electronic customs clearance data has been approved by cbsa", 'in_transit'],
  ['electronic information submitted by shipper', 'registered'],
  ['your parcel is being sent to destination airport', 'in_transit'],
  ['your parcel has arrived at the destination airport', 'in_transit'],
  ['the freight station has issued a pick-up notice', 'in_transit'],
  ['your parcel has been collected from the airline', 'in_transit'],
  ['your parcel has arrived at customs inbound warehouse', 'customs'],
  ['item was released by customs and is now with canada post for processing', 'in_transit'],
  ['your package has been handed over to the courier supplier', 'in_transit'],
  ['item processed', 'in_transit'],
  ['notice card left indicating where and when to pick up item', 'failed_attempt'],
  // An Australian last mile's rows, its places in Chinese brackets, read as an ellipsis: its centre sending the parcel to
  // the delivery station, the station giving it to a driver the afternoon before the round, then the round.
  ['【…】parcel shipped to【…】.', 'in_transit'],
  ['【…】dispatch task assigned to da.', 'in_transit'],
  ['out for delivery', 'out_for_delivery'],
] as const).map(([wording, stage]) => [normalizeStatusWording(wording), stage] as const));

// The place a row of the feed numbered G26 and 950 names in brackets before its wording.
const BRACKETED_PLACE = /^\[[^\]]{0,120}\] /;
// The places a last mile's row names in Chinese brackets, before its wording and within it.
const CHINESE_BRACKETS = /【[^】]{0,120}】/g;

// The same feed's return after a failed round, with the delivering courier's own row in brackets, which names its
// town, its site and its phone: "Returning to seller(【…】【…】 El envío será devuelto al origen. …)".
const RETURNING_TO_SELLER = /^returning to seller(?:\(.*\))?$/;

// The same feed's check of the parcel's weight against the sender's declaration, at the warehouse: a notice, no step.
const WEIGHT_CHECK = normalizeStatusWording("Due to the Difference between the Weighing Weight and the Customer's Reporting Weight, "
  + 'Further Processing is Required.');
const WEIGHT_CHECK_NOTE = "The warehouse checking the parcel's weight against the sender's declaration, not a movement: the parcel keeps the stage it had.";

// JiaYou's number for the last mile, written seconds after its warehouse scans the parcel in.
const NEW_NUMBER = /^new tracking number assigned\b/;
const NEW_NUMBER_NOTE = "JiaYou's number for the last mile, written as its warehouse scans the parcel in: it moves nothing, so the parcel keeps the stage it had.";

// The notices of UniUni and Neighbour Express that they expect the parcel, which JiaYou's feed copies.
const PARTNER_NOTICE = /^shipping information received\. your parcel is on its way to uniuni\b|^shipment data generated in nb system$/;
const PARTNER_NOTICE_NOTE = "The notice of the line that delivers in Canada that it expects the parcel, copied into JiaYou's rows: it moves nothing, so the parcel keeps the stage it had.";

// The proof of a delivery already recorded, under OTHER.
const PROOF_NOTE = "The proof of a delivery already recorded: a document, not a scan, so the parcel keeps the stage it had.";

// WhatsShip's node codes are capitals. A universal provider's own code, such as 17TRACK's `InfoReceived` on the
// partner feed's rows it relays under WhatsShip's name, names no node: the row reads by its wording, as without one.
const NODE_CODE = /^[A-Z][A-Z_ ]*$/;

/** The scan code, with explicit delivery wording where the code is ambiguous; a code-less scan by its wording. */
export function whatsShipStage(code: string | null, wording: string): Stage | undefined {
  if (!code || !NODE_CODE.test(code)) {
    const key = normalizeStatusWording(wording);
    return CODELESS.get(key.replace(BRACKETED_PLACE, '[…] ').replace(CHINESE_BRACKETS, '【…】')) ?? (RETURNING_TO_SELLER.test(key) ? 'exception' : undefined);
  }
  const text = wording.trim();
  if (code === 'OTHER') return OTHER_WORDINGS.get(normalizeStatusWording(text));
  if (code === 'DELIVERY_ATTEMPT') {
    // GLS words its round as the day the parcel is expected.
    if (/^(?:(?:your (?:shipment|parcel|package) is )?out for delivery|the parcel is expected to be delivered during the day)[.!]?$/i.test(text)) return 'out_for_delivery';
    if (/^(?:delivery attempt (?:failed|unsuccessful)|delivery failed)(?:[,:.]|$)/i.test(text)) return 'failed_attempt';
    return undefined;
  }
  if (code === 'DELIVERED') {
    // One last mile words its delivery by the mailbox; GLS says "The parcel has been delivered."; DPD names who took
    // the parcel, "Delivered consignee: <name>".
    return /^(?:delivered(?:[,.]|$| consignee: ?\S)|(?:your|the) (?:shipment|parcel|package) has been delivered(?: successfully)?[.!]?$|the package has been arrived at the mailbox\.?$)/i.test(text) ? 'delivered' : undefined;
  }
  return STAGES.get(code);
}

export function whatsShipStatus(code: string | null, wording: string): ClassifiedStatus | undefined {
  const stage = whatsShipStage(code, wording);
  return stage ? { stage, status: languageStageStatus(stage) } : undefined;
}

export const statusMap: CarrierStatusMap = {
  stage: whatsShipStage,
  gaps: [],
  gapNote: (code, wording) => (wording === WEIGHT_CHECK ? WEIGHT_CHECK_NOTE
    : code === 'OTHER' && wording === 'pod available' ? PROOF_NOTE
    : !code && NEW_NUMBER.test(wording) ? NEW_NUMBER_NOTE
    : !code && PARTNER_NOTICE.test(wording) ? PARTNER_NOTICE_NOTE
    // The flight a parcel is booked on: "Your parcel is expected to take off at 2026-01-10 09:00:00".
    : !code && transportForecast(wording) ? TRANSPORT_FORECAST : undefined),
};
