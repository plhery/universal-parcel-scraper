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
]);

// The partner feed WhatsShip relays without node codes, such as YunExpress's, by its wording. Its own status
// number agrees: 10 for the order data, 20 for the rows that move the parcel.
const CODELESS: ReadonlyMap<string, Stage> = new Map(([
  ['shipment information received', 'registered'],
  ['shipping label created', 'registered'],
  ['shipment arrived at facility', 'in_transit'],
  ['sent to next destination', 'in_transit'],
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
  // Its customs declaration under way, numbered G34.
  ['customs declaration begins', 'customs'],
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
  // A line's warehouse rows after its forecast, before its departure scan, as First Line's and Meitongda's trackers word
  // them: the warehouse's first scan of the parcel, then its packing.
  ['barcode scanning', 'accepted'],
  ['packaged', 'in_transit'],
  // The same line's forecast before them, then its departure scan, its export clearance done, the hand-over to the
  // airline and the flight to the destination airport.
  ['forecast has been received', 'registered'],
  ['leaving scan', 'in_transit'],
  ['export customs declaration completed', 'in_transit'],
  ['hand over to airline', 'in_transit'],
  ['next stop, airport of destination', 'in_transit'],
] as const).map(([wording, stage]) => [normalizeStatusWording(wording), stage] as const));

// The place a row of the feed numbered G26 and 950 names in brackets before its wording.
const BRACKETED_PLACE = /^\[[^\]]{0,120}\] /;

// The same feed's check of the parcel's weight against the sender's declaration, at the warehouse: a notice, no step.
const WEIGHT_CHECK = normalizeStatusWording("Due to the Difference between the Weighing Weight and the Customer's Reporting Weight, "
  + 'Further Processing is Required.');
const WEIGHT_CHECK_NOTE = "The warehouse checking the parcel's weight against the sender's declaration, not a movement: the parcel keeps the stage it had.";

// WhatsShip's node codes are capitals. A universal provider's own code, such as 17TRACK's `InfoReceived` on the
// partner feed's rows it relays under WhatsShip's name, names no node: the row reads by its wording, as without one.
const NODE_CODE = /^[A-Z][A-Z_ ]*$/;

/** The scan code, with explicit delivery wording where the code is ambiguous; a code-less scan by its wording. */
export function whatsShipStage(code: string | null, wording: string): Stage | undefined {
  if (!code || !NODE_CODE.test(code)) return CODELESS.get(normalizeStatusWording(wording).replace(BRACKETED_PLACE, '[…] '));
  const text = wording.trim();
  if (code === 'DELIVERY_ATTEMPT') {
    if (/^(?:your (?:shipment|parcel|package) is )?out for delivery[.!]?$/i.test(text)) return 'out_for_delivery';
    if (/^(?:delivery attempt (?:failed|unsuccessful)|delivery failed)(?:[,:.]|$)/i.test(text)) return 'failed_attempt';
    return undefined;
  }
  if (code === 'DELIVERED') {
    return /^(?:delivered(?:[,.]|$)|your (?:shipment|parcel|package) has been delivered(?: successfully)?[.!]?$)/i.test(text) ? 'delivered' : undefined;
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
  gapNote: (_code, wording) => (wording === WEIGHT_CHECK ? WEIGHT_CHECK_NOTE : undefined),
};
