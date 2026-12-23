// What a carrier's system writes where a scan has no place, in the wording four-px, Shouwu and Takesend relay, and
// the data centers of UniUni and Neighbour Express, where a shipper's notice is booked.
const PLACEHOLDER = /^(?:null|undefined|unknown|n\/a|待补充|system|(?:uni|nb) data center)$/i;
// Labels lines put where a town belongs, alone or beside a town or a country: the delivery SwiftX's rows are filed at
// ("US, Example Town, Delivery Location"), whoever moves a parcel between airports ("IT, Linehaul Agent"), the platform's
// user ("US, SYSTEM"), InPost's name for one of its lockers, and what a tracker shows a visitor who is not signed in.
const LABEL = /^(?:null|undefined|unknown|n\/a|system|delivery location|linehaul agent|inpost|available after logging in)$/i;
// The same delivery ahead of its town without a comma: "Delivery Location Example Town".
const LEADING_LABEL = /^delivery location\s+(?=\S)/i;
// A dash left where the place's second part is missing: "Example Airport -".
const TRAILING_DASH = /\s+[-–]\s*$/;
// A state and postcode a line writes twice: "Example Town, NJ 00000 NJ 00000".
const TWICE = /\b([A-Z]{2} \d{5}(?:-\d{4})?) \1$/;

/** Whether a scan's place is a placeholder for none: a word such as "null", or only dashes or dots. */
export function namesNoPlace(location: string): boolean {
  const text = location.trim();
  return PLACEHOLDER.test(text) || LABEL.test(text) || !/[\p{L}\p{N}]/u.test(text);
}

/**
 * A scan's place as it is shown, or undefined when it names none: joined from parts, it keeps the parts it has (",,,CA" is
 * "CA") without the labels that name no place.
 */
export function shownPlace(location: string): string | undefined {
  const parts = location.split(','), named = parts.filter((part) => part.trim() && !LABEL.test(part.trim()));
  const place = (named.length === parts.length ? location : named.join(',').trim())
    .replace(LEADING_LABEL, '').replace(TRAILING_DASH, '').replace(TWICE, '$1');
  return namesNoPlace(place) ? undefined : place;
}
