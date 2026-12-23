/**
 * The English of carriers' systems as a reader reads it: words they misspell, spelt right, and the few sentences of a
 * line or an airport no reader understands, said plainly. Many lines copy the same ones. Results show these words, and
 * the maps are keyed on them (`normalizeStatusWording`), so a scan has one stage in the carrier's words and as shown.
 */
const SPELT: Readonly<Record<string, string>> = {
  arriyal: 'arrival', attransit: 'at transit', cleanrance: 'clearance', clearence: 'clearance', deliverey: 'delivered', departured: 'departed',
  depature: 'departure', destinated: 'destination', destnation: 'destination', ditrict: 'district', drvier: 'driver', excption: 'exception',
  infomation: 'information', infommation: 'information', internationaliy: 'international', internationality: 'international',
  linehual: 'linehaul', logitics: 'logistics', recceived: 'received', receipient: 'recipient', recieved: 'received', recipent: 'recipient',
  registed: 'registered', relased: 'released', shipiment: 'shipment', submited: 'submitted', succesfully: 'successfully', trnsit: 'transit',
  'airpost security': 'airport security', 'temporary stopped': 'temporarily stopped', 'will departure to': 'will depart to',
};
const MISSPELT = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${Object.keys(SPELT).join('|')})(?![\\p{L}\\p{N}_])`, 'giu');

// Whole scans, without their full stop. GHA is the airport's ground handling agent and NOA its notice of arrival; a
// flight's panels are the pallets its cargo stands on; the others are two labels or two copies in one.
const SENTENCES: Readonly<Record<string, string>> = {
  'NOA-Notification of arrival from GHA': "The airport's cargo handler has announced the arrival",
  'The NOA has been received': 'The notice of arrival has been received',
  'During the panel removal process': 'The cargo is being unloaded from its pallets',
  'The panel has been removed and is awaiting customs inspection': 'The cargo is unloaded and awaits customs inspection',
  'Parcel departure in Transit Facility, Parcel Departure': 'Parcel departed from the transit facility',
  'Arrived at logistics carrier Facility In Transit to Next Facility': "Arrived at the carrier's facility, in transit to the next facility",
  'Arrive at the delivery location Picked up by Shipping Partner': 'Picked up by the shipping partner',
};
const PLAIN = new Map(Object.entries(SENTENCES).map(([sentence, plain]) => [sentence.toLowerCase(), plain]));

/** A scan's words with the misspellings carriers are known for spelt right, in the capitals they had, and their jargon said plainly. */
export function respelled(text: string): string {
  const [, sentence, stop] = /^\s*(.*?)(\.?)\s*$/s.exec(text)!;
  const plain = PLAIN.get(sentence!.toLowerCase());
  if (plain) return plain + stop!;
  return text.replace(MISSPELT, (word) => {
    const right = SPELT[word.toLowerCase()]!;
    if (word === word.toUpperCase()) return right.toUpperCase();
    return word[0] === word[0]!.toUpperCase() ? right[0]!.toUpperCase() + right.slice(1) : right;
  });
}
