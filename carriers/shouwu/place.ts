// The country's code a facility's name can open with, as in "CN,SAMPLE Sort Facility", or the
// empty one before a last mile's town, as in ",SAMPLE TOWN".
const COUNTRY_PREFIX = /^(?:[A-Z]{2})?,(?=\p{L})/u;
// The town, state, country and postcode FedEx's rows open with, as Shouwu relays them:
// "SAMPLE TOWN, CA, US, 00000, Arrived at FedEx location". The postcode has a digit.
const RELAYED_PLACE = /^\p{L}[\p{L}\p{M} .'’-]{0,59}, [A-Z]{2}, [A-Z]{2}, (?:(?=[A-Z\d -]*\d)[A-Z\d][A-Z\d -]{1,8}[A-Z\d], )?(?=\p{L})/u;

/** A scan's place without the country's code it opens with: the facility's or the town's name. */
export function withoutCountryCode(location: string): string {
  return location.replace(COUNTRY_PREFIX, '');
}

/** A scan's wording without the town, state, country and postcode a relayed FedEx row opens with. */
export function withoutRelayedPlace(description: string): string {
  return description.replace(RELAYED_PLACE, '');
}

// A last mile's sentence as Shouwu relays it, between the country's code and its own Chinese label, or
// "null" where it has none: "FR, Votre envoi a été distribué.,签收成功". The code is the scan's place.
const RELAYED_LABEL = /^[A-Z]{2}, (.+?\S),(?:null|[^,]*\p{Script=Han}[^,]*)$/u;

/** A relayed last mile's sentence without the country's code before it and Shouwu's label after it. */
export function withoutRelayedLabel(description: string): string {
  return RELAYED_LABEL.exec(description.trim())?.[1] ?? description;
}

// The last mile's note after a scan, which can repeat it: "Delivery failed, Carrier note: Delivery failed".
const REPEATING_NOTE = /^(.+), Carrier note: (.+)$/;

/**
 * A scan's wording said once: a line's milestone title followed by the same words as its description, as
 * "Out for delivery Out for delivery", or a scan whose last mile's note repeats it.
 */
export function withoutRepeat(description: string): string {
  const words = description.replace(/\s+/g, ' ').trim();
  const half = (words.length - 1) / 2;
  if (half > 0 && Number.isInteger(half) && words[half] === ' ' && words.slice(0, half) === words.slice(half + 1)) return words.slice(0, half);
  const note = REPEATING_NOTE.exec(words);
  return note && note[1] === note[2] ? note[1]! : description;
}
