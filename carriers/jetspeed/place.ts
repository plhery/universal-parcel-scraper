import { spelled } from './status.js';

// The places named in rows shown whole, their words left as they come: those of the plan's round and delivery, of the
// other line and of its older template. `row.ts` reads the rows shown without their place.
const PLACES: readonly ((wording: string) => string | undefined)[] = [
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

/** The place the wording of a row shown whole names, if any. */
export function jetspeedPlace(wording: string): string | undefined {
  for (const read of PLACES) {
    const place = read(wording)?.trim();
    if (place) return place;
  }
  return undefined;
}
