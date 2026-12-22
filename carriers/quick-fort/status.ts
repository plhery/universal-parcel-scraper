import { statusWordings } from '../../core/status/english.js';
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS = statusWordings(statuses.entries);

// The rows that name a city, an airport or a country: "… d'origine à Toronto.", "… de l'aéroport international Pearson
// de Toronto.", "… à l'aéroport in DE.", and in English "… processing facility Toronto.", "<town> Processing Center has received it [<town>]",
// "Shipment arrived at DE Airport", "… at the DE destination processing facility.", "… for destination processing. Sampleburg.".
const PLACES = [
  /^(le colis est arrivé au centre de traitement d'origine à ).+?(\.?)$/,
  /^(l'envoi est arrivé au terminal de fret de l'aéroport ).+?(\.?)$/,
  /^(l'envoi a quitté l'aéroport ).+?( et est en transport international\.?)$/,
  /^(l'envoi est arrivé à l'aéroport ).+?(\.?)$/,
  /^(parcel received at the processing facility ).+?(\.?)$/,
  /^(parcel sorted and ready for international dispatch ).+?(\.?)$/,
  /^(parcel departed the processing facility ).+?(\.?)$/,
  /^().+?( processing center has received it \[…\]\.?)$/,
  /^(shipment arrived at ).+?( airport\.?)$/,
  /^(shipment arrived at the ).+?( destination processing facility\.?)$/,
  /^(shipment information has been received for destination processing\. ).+?(\.?)$/,
];

// The places the parser takes out of the English rows, a postcode or a street with them, as wordings observed
// before it did still carry them: "… local warehouse in <region>,<country>,<postcode>,<town>.", "Out for delivery in
// <town>,<postcode>,<country>", "… delivery station, serving <town>,<postcode>.", "Arrived at the delivery station
// <town>,<county>,<postcode>", "Delivered <street> <number>". A place it leaves goes too, one without a postcode or a
// two-letter code or before the row's end: "… local warehouse in,usa,<town>.", "… at the processing center
// <town>,<postcode>,sorting center".
const WITHIN = [
  /^(consignment received at the local warehouse) in[ ,][^.]+(\.?)$/,
  /^(out for delivery) in [^.]+(\.?)$/,
  /^(parcel arrived at the local delivery station), serving [^.]+(\.?)$/,
  /^(arrived at the delivery station) (?:[^,.]{1,40},){1,5}[^,.]{1,40}(\.?)$/,
  /^(delivered) (?=.*\d).+?(\.?)$/,
  /^(the parcel has arrived at the processing center) [^.]+,sorting center(\.?)$/,
];

// A town and a three-letter country leading a row, which the parser leaves: "<town>,usa,Order information received …".
const LEADING = /^\p{L}[\p{L}\p{M}' -]{0,39},[a-z]{3},(?=\S)/u;

// The place in brackets before, within or after the sentence, a town with or without its country, or a country:
// "[<town> CHN] The order information has been sent", "About to be sent to the [<country>] warehouse", "Package leaves
// processing center [<town>]", "Origin processing completed [<town>].", "Arrive at Airport [<country>]".
const BRACKETED = /\[[^\]]{1,40}\]/g;

/**
 * The key a row's `normalizeStatusWording` wording is mapped under: a city, airport or country it names becomes an
 * ellipsis, as does a place in brackets anywhere in it, a place the parser takes out or leaves before or within
 * the row goes, and a doubled final full stop is one.
 */
export const quickFortScanKey = (wording: string): string => {
  const key = wording.replace(LEADING, '').replace(/\.(?:\s*\.)+$/, '.')
    .replace(BRACKETED, '[…]');
  const within = WITHIN.find((pattern) => pattern.test(key));
  if (within) return key.replace(within, '$1$2');
  const place = PLACES.find((pattern) => pattern.test(key));
  return place ? key.replace(place, '$1…$2') : key;
};

/** The stage Quick Fort's map gives a row's `normalizeStatusWording` wording. */
const mappedStage = (wording: string): Stage | undefined => WORDINGS.stage(quickFortScanKey(wording));

/**
 * Quick Fort's rows have no codes: its map reads the carrying network's French and English sentences, then the shared
 * classifier reads any other, without a fallback stage.
 */
export function quickFortStage(wording: string): ClassifiedWording | null {
  if (!wording) return null;
  const mapped = mappedStage(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const staged = classifyWording(wording, 'in_transit');
  return staged.source === 'none' ? null : staged;
}

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => mappedStage(wording), gaps: [] };
