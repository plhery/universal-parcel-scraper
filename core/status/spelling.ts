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
  registed: 'registered', relased: 'released', shipiment: 'shipment', submited: 'submitted', succeded: 'succeeded', succesfully: 'successfully', trnsit: 'transit',
  urrently: 'currently',
  'airpost security': 'airport security', 'has expected to': 'is expected to', 'temporary stopped': 'temporarily stopped', 'will departure to': 'will depart to',
};
const MISSPELT = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${Object.keys(SPELT).join('|')})(?![\\p{L}\\p{N}_])`, 'giu');

// Whole scans, without their full stop. GHA is the airport's ground handling agent and NOA its notice of arrival; a
// flight's panels are the pallets its cargo stands on; a MAWB is the air waybill of the whole flight's cargo; the others
// are two labels or two copies in one.
const SENTENCES: Readonly<Record<string, string>> = {
  'NOA-Notification of arrival from GHA': "The airport's cargo handler has announced the arrival",
  'The NOA has been received': 'The notice of arrival has been received',
  'During the panel removal process': 'The cargo is being unloaded from its pallets',
  'The panel has been removed and is awaiting customs inspection': 'The cargo is unloaded and awaits customs inspection',
  'The panel has been dismantled,During customs clearance': 'The cargo is unloaded and in customs clearance',
  'The flight has landed and is awaiting panel removal': 'The flight has landed and its cargo waits to be unloaded',
  'Under destuffing, waiting for pickup instructions': 'The cargo is being unloaded, awaiting the notice for its pickup',
  'Start Site Transport Shipment': 'Shipped from the origin site',
  'SZX, START SITE TRANSPORT SHIPMENT': 'Shipped from the origin site',
  'Parcel currently being arrived': 'The parcel is arriving',
  'Parcel departure in Transit Facility, Parcel Departure': 'Parcel departed from the transit facility',
  'Arrived at logistics carrier Facility In Transit to Next Facility': "Arrived at the carrier's facility, in transit to the next facility",
  'Arrive at the delivery location Picked up by Shipping Partner': 'Picked up by the shipping partner',
  'Pre-alerted shipment enriched by PostNL management': "PostNL has the shipment's data",
  'Parcel is leaving Airport, Parcel Leaving Port': 'Parcel is leaving the airport',
  'Parcel arrives at Airport, Parcel Arrival': 'Parcel has arrived at the airport',
  'Connecting flights flight takeoff': 'The connecting flight has departed',
  'Arrival at domestic international airport': "Arrived at the origin's international airport",
  'Departure from the airport of origin domestic': 'Departed from the origin airport',
  'Flight departure subject to actual arrival time': 'The flight has departed, its arrival time may change',
  'Flight landing, dismantling board in progress': 'The flight has landed and its cargo is being unloaded',
  'The flight has arrived and is awaiting dismantling': 'The flight has arrived and its cargo waits to be unloaded',
  'Dismantling and picking up goods in progress': 'The cargo is being unloaded and picked up',
  'Dismantling in progress': 'The cargo is being unloaded',
  'Destination port airline dismantling board': 'The airline is unloading the cargo at the destination airport',
  'The cargo tally in the supervised warehouse is in progress': 'The cargo is being counted in the customs warehouse',
  'The cargo tally in the supervision warehouse has been completed': 'The cargo has been counted in the customs warehouse',
  'transfer to local acting company International self-operation team': 'Transferred to the local carrier',
  'The package is shipped from the transfer warehouse to the airport Export customs clearance in progress':
    'The package has left the transfer warehouse for the airport, export customs clearance in progress',
  'MAWB Received': "The flight's air waybill has been received",
  'Arriving at the departure airport in the process of arranging': 'Arriving at the departure airport, flight being arranged',
  'Flight arrived, pallet breakdown in progress': 'The flight has arrived and its cargo is being unloaded',
  'The plane has landed and the boarding process is underway': 'The flight has landed and its cargo is being unloaded',
  'The dismantled panels have been completed and are currently being picked up for customs clearance': 'The cargo is unloaded and being collected for customs clearance',
  'Shipment in transit for trunk transfer to destination hub': 'In transit to the destination hub',
  'Your parcel had been recovery from Airline': 'Your parcel has been collected from the airline',
  'Clearance agency picked': 'Collected by the customs agent',
  'local carrier Agent Import customs clearance': "Import customs clearance by the local carrier's agent",
  'Accepted at logistics carrier Regional Destination Facility': "Accepted at the carrier's regional destination facility",
  'Arrived at weighing district of warehouse': "Arrived at the warehouse's weighing area",
  'Shipment arrived to sorting centre / Shipment in the sorting centre': 'Shipment arrived at the sorting centre',
  'HUB Storage': 'Stored at the hub',
  'Domestic allocation has begun': 'Domestic sorting has begun',
  'Under domestic allocation': 'Domestic sorting is in progress',
  'Domestic allocation has been completed': 'Domestic sorting is complete',
  'Start on-site transportation and shipment': 'Shipped from the origin site',
  'Prepared for last mile handover': 'Ready to be handed over to the local carrier',
  'Shipment delivered to iMile RDC or Lastmile vendor': 'Transferred to iMile or the local carrier',
  'Move to the next lower-level branch office': 'On its way to the next branch office',
  'It is currently in transit to the next facility': 'In transit to the next facility',
  'In transit, it is currently in transit to the next facility': 'In transit to the next facility',
  'Flight has flown': 'The flight has departed',
  'The flight has been departed': 'The flight has departed',
  'Shipment of flight departure': 'Flight departure',
  'Leave the city': 'Left the city',
  'Customs clearanceisin progress': 'Customs clearance is in progress',
  'Pre-alerted and sorted on journey': 'Sorted on the way',
  'Shipment held by Planning Desk': "Held by PostNL's planning desk",
  'Shipment (pan) data uploaded': 'Shipment data uploaded',
  'Sollicitation Client pour replace colis': 'Client sollicité pour replacer le colis',
  // The English beside a line's Chinese, where it says something else than the Chinese does: 目的港已提货, 已提货，安排清关中,
  // 已提回等待清关, 卡转中, 通关放行, 催促理货中, 货物已交仓，留意扫描, 查验已放行 and 拆板中.
  'Delivery has been made at the destination port': 'The goods have been collected at the destination port',
  'Delivery has been made and customs clearance is being arranged': 'The goods have been collected and customs clearance is being arranged',
  'Returned waiting for customs clearance': 'The goods have been collected and wait for customs clearance',
  'Card transferring': 'Transfer by truck',
  'After customs clearance': 'Released by customs',
  'Urging for delivery': 'The cargo handler has been asked to sort the goods faster',
  'Pay attention to scanning': 'Handed to the warehouse, awaiting its scan',
  'Check the items that have been released': 'Released after the customs inspection',
  'Dismantling the board': 'The cargo is being unloaded from its pallets',
  'The flight landed, and the board was dismantled and cleared': 'The flight has landed, its cargo is being unloaded and cleared',
};
const PLAIN = new Map(Object.entries(SENTENCES).map(([sentence, plain]) => [sentence.toLowerCase(), plain]));
// The day a flight should land on, ahead of its verb: "is expected to 12.24 land".
const LANDS_ON = /\bis expected to (\d{1,2}\.\d{1,2}) land\b/i;
// The day of the month as a bare number that ends the scan (an ellipsis in a map): "expected to land at 11", and "expected
// to be Flight 17" for the flight of the 17th.
const LANDS_AT = /\bexpected to land at (\d{1,2}|…)(?=\.?$)/i;
const FLIGHT_OF = /\bhave been arranged on a flight, expected to be flight (\d{1,2}|…)(?=\.?$)/i;
const dayOf = (day: string): string => (day === '…' ? day
  : day + (/^1[123]$/.test(day) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Readonly<Record<string, string>>)[day.at(-1)!] ?? 'th'));

// Two sentences without a space between: "Delivery details updated.Recipient information updated". Not within a name in 【】, nor in a shop's address.
const JOINED_SENTENCES = /(?<=\p{Ll}{3})\.(?!(?:Com|Cedis)\b)(?=\p{Lu}[\p{Ll}'’]+ \p{L})(?![^【】]*】)/gu;

// InPost's titles, whose full stop comes ahead of the comma that joins their sentence: "On the road., Your parcel is…".
const STOPPED_TITLE = /^(\p{Lu}[^.,]{2,44})\.,\s*(?=\p{Lu}\p{Ll}|It’s)/u;
// Emile's steps, as its own history and the lines that copy it give them, with the driver or the city in brackets after them.
const EMILE_STEPS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^task assigned(?=$| \()/i, 'Delivery task assigned'],
  [/^arrive transithub(?=$| \()/i, 'Arrived at the transit hub'],
];
// Words that are misspelt together: "On it's way to bbox locker", "Please wait in patience".
const ITS_WAY = /\b(on it)['’](s way)\b/gi;
const IN_PATIENCE = /\b(wait) in patience\b/gi;

/** A scan's words with the misspellings carriers are known for spelt right, in the capitals they had, and their jargon said plainly. */
export function respelled(text: string): string {
  const spelt = text.replace(MISSPELT, (word) => {
    const right = SPELT[word.toLowerCase()]!;
    if (word === word.toUpperCase()) return right.toUpperCase();
    return word[0] === word[0]!.toUpperCase() ? right[0]!.toUpperCase() + right.slice(1) : right;
  }).replace(LANDS_ON, 'is expected to land on $1')
    .replace(LANDS_AT, (_, day: string) => `expected to land on the ${dayOf(day)}`)
    .replace(FLIGHT_OF, (_, day: string) => `are booked on a flight expected on the ${dayOf(day)}`)
    .replace(STOPPED_TITLE, '$1. ').replace(JOINED_SENTENCES, '. ')
    .replace(ITS_WAY, '$1$2').replace(IN_PATIENCE, '$1 patiently');
  const [, sentence, stop] = /^\s*(.*?)(\.?)\s*$/s.exec(spelt)!;
  const plain = PLAIN.get(sentence!.toLowerCase());
  return plain ? plain + stop! : EMILE_STEPS.reduce((words, [step, reading]) => words.replace(step, reading), spelt);
}
