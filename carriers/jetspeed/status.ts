import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

// The tracker's English rows, by their `normalizeStatusWording` wording. Some name a place, a
// warehouse's address, the area a delivery station serves, or the destination by its country code
// or by a partner and country's names, before or after the fixed words.
const WORDINGS: readonly (readonly [RegExp, Stage])[] = [
  [/(?:^|,)order information received by the carrier\.?$/, 'registered'],
  // A line within the United States writes its country and town or state after a comma instead of a space.
  [/^consignment received at the local warehouse in[ ,].+\.$/, 'accepted'],
  [/^parcel received at the processing facility .+\.$/, 'in_transit'],
  [/^parcel sorted and ready for international dispatch .+\.$/, 'in_transit'],
  [/^parcel departed the processing facility .+\.$/, 'in_transit'],
  [/^parcel departed the [a-z][a-z ]{0,40} processing facility\.$/, 'in_transit'],
  [/^origin processing completed \[.+\]\.$/, 'in_transit'],
  [/^shipment is ready for transfer to the departure airport\.$/, 'in_transit'],
  [/^shipment arrived at the departure airport cargo facility\.$/, 'in_transit'],
  [/^shipment handed over to the air carrier at the departure airport\.$/, 'in_transit'],
  [/^shipment departed the origin airport; international line-haul transit is in progress\.$/, 'in_transit'],
  [/^shipment arrived at [a-z][a-z ]{1,40} airport$/, 'in_transit'],
  [/^shipment arrived at the [a-z][a-z ]{1,60} destination processing facility\.$/, 'in_transit'],
  [/^shipment information has been received for destination processing\.(?: (?:[a-z][a-z ]{0,60})?\.)?$/, 'in_transit'],
  [/^arrival processing is in progress\.$/, 'in_transit'],
  [/^destination processing completed\.$/, 'in_transit'],
  [/^shipment transferred to the carrier\.$/, 'in_transit'],
  // The warehouse may follow with its town and postcode.
  [/^shipment arrived at the local warehouse(?: [^;]{1,60})?; inbound processing is in progress\.$/, 'in_transit'],
  [/^shipment entered the local delivery network\.$/, 'in_transit'],
  [/^parcel arrived at the local delivery station, serving .+\.$/, 'in_transit'],
  [/^delivery has been scheduled with the carrier\.$/, 'in_transit'],
  // Another line's rows, shorter, with the origin hub or town, or the destination's country, in brackets before or after
  // the fixed words. Its first scan is at the hub, after the order's data.
  [/^\[[^\]]{1,60}\] the order information has been sent\.?$/, 'registered'],
  [/^\[[^\]]{1,60}\] consignment received at transit point\.?$/, 'accepted'],
  [/^[a-z][a-z ]{0,40} processing center has received it \[[^\]]{1,60}\]\.?$/, 'in_transit'],
  [/^package has been sorted and is ready to be sent \[[^\]]{1,60}\]\.?$/, 'in_transit'],
  [/^about to be sent to the \[[^\]]{1,60}\] warehouse\.?$/, 'in_transit'],
  [/^arrived at \[[^\]]{1,60}\] warehouse, sorting in progress\.?$/, 'in_transit'],
  // The destination's last mile sending the parcel on to the branch it names, the place it goes to.
  [/^(?:move|on its way) to the next (?:[a-z][a-z .'-]{0,40} )?branch office\.?$/, 'in_transit'],
  // Its delivery station, named by its town, area and postcode, hours after the parcel moved on to the branch.
  [/^arrived at the delivery station [^,]{1,60}(?:,[^,]{1,60}){1,3}\.?$/, 'in_transit'],
  // Its round and its delivery, after the town, area and postcode, or the town and postcode alone; the delivery's country
  // comes before the postcode and the address after the word. The UK last mile's delivery has a British postcode there.
  [/^[^,]{1,60}(?:,[^,\d]{1,60})?,\d{4,5} out for delivery\.?$/, 'out_for_delivery'],
  [/^[^,]{1,60}(?:,[^,\d]{1,60})?,[a-z][a-z ]{1,40},(?:\d{4,5}|[a-z]{1,2}\d[a-z\d]? ?\d[a-z]{2}),delivered\b/, 'delivered'],
  [/^package leaves processing center \[[^\]]{1,60}\]\.?$/, 'in_transit'],
  // The export's clearance at the origin, not the destination's customs.
  [/^export customs\/release \[[^\]]{1,60}\]\.?$/, 'in_transit'],
  [/^express delivery arrives at the international processing center \[[^\]]{1,60}\]\.?$/, 'in_transit'],
  [/^the shipment leaves the international processing center \[[^\]]{1,60}\]\.?$/, 'in_transit'],
  [/^handed over to the carrier for transportation \[[^\]]{1,60}\]\.?$/, 'in_transit'],
  [/^departure international airport\.?$/, 'in_transit'],
  [/^in air transportation\.?$/, 'in_transit'],
  [/^arrive at airport \[[^\]]{1,60}\]\.?$/, 'in_transit'],
  // The air freight taken off its pallet at the destination airport, then held for the import's inspection.
  [/^the cargo is being unloaded from its pallets\.?$/, 'in_transit'],
  [/^the cargo is unloaded and awaits customs inspection\.?$/, 'customs'],
  [/^customs clearance is in progress\.?$/, 'customs'],
  [/^inspection documents are being submitted\.?$/, 'customs'],
  [/^the customs clearance is in good condition\.?$/, 'customs'],
  [/^clearance in the destination country has been completed\.?$/, 'in_transit'],
  // The import's clearance stopped for missing documents, after the inspection it waited for: held in customs.
  [/^import clearance failed: insufficient documentation submitted\.?$/, 'customs'],
  [/^customs clearance unsuccessful due to missing documents\.?$/, 'customs'],
  // The import's clearance waiting for documents not yet received, after the inspection's: held in customs.
  [/^customs clearance pending: required paperwork not received\.?$/, 'customs'],
  // The same hold worded as a clearance issue, the documents customs asked for incomplete.
  [/^clearance issue: documents required by customs are incomplete\.?$/, 'customs'],
  // The same hold in another template's words.
  [/^held at customs: shipment documentation is incomplete\.?$/, 'customs'],
  // The UK last mile's round, with its town, postcode and county, then the country, after the words.
  [/^out for delivery in [^,]{1,60}(?:,[^,]{1,60}){1,3}\.?$/, 'out_for_delivery'],
  // A line within the United States writes the same order data after the town, state, postcode and country.
  [/^(?:[^,]{1,60},){1,4}the order information has been sent\.?$/, 'registered'],
  // Its facilities' scans, after the town, state and postcode or the state alone. The first, at the town that sent the
  // order data, can come again at a later facility, so it is not the acceptance.
  [/^(?:[^,]{1,60},){1,3}(?:processing at facility|departed from facility|arrived regional origin facility|in transit to next facility)\.?$/, 'in_transit'],
  // Its line haul from the state's sorting centre, then a transfer warehouse's check-in, written without a place.
  [/^shipment scan [^;]{1,60}; long distance transportation will begin soon\.?$/, 'in_transit'],
  [/^goods are undergoing warehousing registration\.?$/, 'in_transit'],
  [/^warehousing registration completed\.?$/, 'in_transit'],
  [/^in long-distance transportation\.?$/, 'in_transit'],
  // The import clearance held for documents.
  [/^customs clearance (?:failed: incomplete documentation provided|delayed: incomplete shipping documents)\.?$/, 'customs'],
  // The destination's processing facility, by its town: the parcel's arrival and the facility's record of it.
  [/^shipment arrived at the \S.{0,60} destination processing facility\.?$/, 'in_transit'],
  [/^shipment information has been received for destination processing\.(?: \S.{0,60})?$/, 'in_transit'],
  // The bracketed line's rows as an older template wrote them, spelling slips aside (`spelled`): the origin's town leads
  // the first rows with its state, postcode or country and ends the next ones bare, the warehouse is "overseas", and the
  // import's clearance ends with the destination's code or none.
  [/^(?:[^,]{1,60},\s?){1,4}consignment received at transit point\.?$/, 'accepted'],
  [/^(?:[^,]{1,60},\s?){1,3}processing center has received it\.?$/, 'in_transit'],
  [/^(?:[^,]{1,60},\s?){1,3}package has been sorted and is ready to be sent\.?$/, 'in_transit'],
  [/^package leaves processing center [^[\]]{1,60}$/, 'in_transit'],
  [/^export customs\/release [^[\]]{1,60}$/, 'in_transit'],
  [/^express delivery arrives at the international processing center [^[\]]{1,60}$/, 'in_transit'],
  [/^the shipment leaves the international processing center [^[\]]{1,60}$/, 'in_transit'],
  [/^handed over to the carrier for transportation [^[\]]{1,60}$/, 'in_transit'],
  [/^(?:the panel has been dismantled, ?during customs clearance [a-z]{2}|the cargo is unloaded and in customs clearance)\.?$/, 'customs'],
  [/^inspection documents are being submitted [a-z]{2}\.?$/, 'customs'],
  [/^customs clearance completed\.?$/, 'in_transit'],
  [/^about to be sent to the overseas warehouse\.?$/, 'in_transit'],
  [/^arrived at overseas warehouse, ?sorting in progress\.?$/, 'in_transit'],
  [/^arrival package processing (?:[^,]{1,60},){1,4}sorting center\.?$/, 'in_transit'],
];

// Rows as they are shown once the place written into them is taken out (`row.ts`, `scanWords`), too bare for another source's words.
const SHOWN: readonly (readonly [RegExp, Stage])[] = [
  [/^the order information has been sent\.?$/, 'registered'],
  [/^consignment received at transit point\.?$/, 'accepted'],
  [/^consignment received at the local warehouse\.$/, 'accepted'],
  [/^parcel (?:received at|departed) the processing facility\.$/, 'in_transit'],
  [/^parcel sorted and ready for international dispatch\.$/, 'in_transit'],
  [/^origin processing completed\.$/, 'in_transit'],
  [/^parcel arrived at the local delivery station\.$/, 'in_transit'],
  [/^arrived at the delivery station\.?$/, 'in_transit'],
  [/^out for delivery\.?$/, 'out_for_delivery'],
  [/^(?:processing at facility|departed from facility|arrived regional origin facility|in transit to next facility)\.?$/, 'in_transit'],
  [/^(?:[a-z][a-z ]{0,40} processing center has received it|package has been sorted and is ready to be sent|package leaves processing center|export customs\/release|express delivery arrives at the international processing center|the shipment leaves the international processing center|handed over to the carrier for transportation|arrive at airport)\.?$/, 'in_transit'],
];

// The slips of the older template, each a word its other rows spell right.
const SLIPS: readonly (readonly [RegExp, string])[] = [
  [/\binfommation\b/gi, 'information'], [/\bconsianment\b/gi, 'consignment'], [/\bintemational\b/gi, 'international'],
  [/\bclearanceis\b/gi, 'clearance is'], [/\bcente r(?=\p{L})/giu, 'center '],
];

/** A row's wording with the older template's misspelt words put right. */
export function spelled(wording: string): string {
  return SLIPS.reduce((text, [slip, word]) => text.replace(slip, (found) => found[0]! + word.slice(1)), wording);
}

/** The stage JETSPEED's map gives a row, by its `normalizeStatusWording` wording. */
export function jetspeedStage(wording: string): Stage | undefined {
  const words = spelled(wording);
  return WORDINGS.find(([pattern]) => pattern.test(words))?.[1];
}

/**
 * A row's stage: the map's, else the shared rules' without a fallback stage, as on Quick Fort's tracker, so a row the
 * map does not know yet still shows the parcel moving.
 */
export function jetspeedRowStage(wording: string): ClassifiedWording | null {
  const mapped = jetspeedStage(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const staged = classifyWording(wording, 'in_transit');
  return staged.source === 'none' ? null : staged;
}

/** The map reads a row's wording, which comes without a code, whole or as it is shown. */
export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => jetspeedStage(wording) ?? SHOWN.find(([pattern]) => pattern.test(wording))?.[1], gaps: [],
};
