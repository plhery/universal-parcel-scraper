import { spelled } from './status.js';

// The places rows name in their wording: the origin's town, with its state and country, ahead of
// or inside the words; the origin hub in brackets; the country of the airport or facility the
// parcel reached; the town the delivery station serves, or its own town and area, before its postcode, as the round and
// the delivery name them too.
const PLACES: readonly ((wording: string) => string | undefined)[] = [
  (wording) => /^(.+?),([A-Z]{2}),([A-Z]{2}),[^,]+,Order information received by the carrier\.?$/.exec(wording)?.slice(1).join(', '),
  (wording) => {
    const match = /^Consignment received at the local warehouse in ([A-Z]{2}),([A-Z]{2}),[^,]+,(.+)\.$/.exec(wording);
    return match ? `${match[3]}, ${match[1]}, ${match[2]}` : undefined;
  },
  (wording) => /^Origin processing completed \[(.+)\]\.$/.exec(wording)?.[1],
  (wording) => /^Shipment arrived at (?:the )?([A-Z]{2}) (?:Airport|destination processing facility\.)$/.exec(wording)?.[1],
  (wording) => /, serving (.+?),\d{4,5}\.$/.exec(wording)?.[1],
  (wording) => /^Arrived at the delivery station ([^,]{1,60}),([^,\d]{1,60}),\d{4,5}\.?$/.exec(wording)?.slice(1).join(', '),
  // The round and the delivery may name the town alone, without its area.
  (wording) => /^([^,]{1,60})(?:,([^,\d]{1,60}))?,\d{4,5} Out for Delivery\.?$/i.exec(wording)?.slice(1).filter(Boolean).join(', '),
  (wording) => /^([^,]{1,60})(?:,([^,\d]{1,60}))?,[A-Za-z][A-Za-z ]{1,40},(?:\d{4,5}|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}),Delivered\b/i
    .exec(wording)?.slice(1).filter(Boolean).join(', '),
  // The other line's hub, town or country, in brackets before, among or after the words
  // ("About to be sent to the [Example] warehouse").
  (wording) => /(?:^| )\[([^\]]{1,60})\](?: |\.?$)/.exec(wording)?.[1],
  // Its older template's town: ahead of the words with its state, postcode and country, or bare after them, and the
  // sorting centre's with its area and postcode.
  (wording) => /^([^,[\]]{1,60}),\s?([A-Z]{2}),(?:\s?\d{5},\s?([A-Z]{2,3}),)?\s?(?:The order information has been sent|Consignment Received At Transit Point|Processing Center has received it|Package has been sorted and is ready to be sent)\.?$/i
    .exec(spelled(wording))?.slice(1).filter(Boolean).join(', '),
  (wording) => /^(?:Package leaves processing center|Export customs\/release|(?:Express delivery arrives at|The shipment leaves) the International processing center|Handed over to the carrier for transportation) ([^[\]]{1,60})$/i
    .exec(spelled(wording))?.[1],
  (wording) => /^Arrival Package Processing ([^,]{1,60}),([^,\d]{1,60}),\d{4,5},sorting center\.?$/i.exec(wording)?.slice(1)
    .filter((part, index, parts) => part !== parts[index - 1]).join(', '),
];

/** The place a row's wording names, if any. */
export function jetspeedPlace(wording: string): string | undefined {
  for (const read of PLACES) {
    const place = read(wording)?.trim();
    if (place) return place;
  }
  return undefined;
}
