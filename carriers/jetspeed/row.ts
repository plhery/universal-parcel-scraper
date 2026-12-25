// How the tracker writes a place into a row's words: a list of its town, state, country and postcode before, within or
// after them. The words are shown without it, and it is the row's place.
import { countryCode, usStateTimeZone } from '../../core/time/index.js';
import { jetspeedPlace } from './place.js';
import { spelled } from './status.js';

/** A row as it is shown. A row that is `short` names a town or an area without its country, which another row can give. */
export interface JetspeedRow {
  readonly description: string;
  readonly location?: string;
  readonly short?: true;
}

const POSTCODE = /^[A-Z]{0,2}\d[A-Z\d -]{1,8}$/i;
// The rows of a line within the United States, after the town, state and postcode or the state alone.
const FACILITY = /^((?:[^,]{1,60},\s?){1,5})(the order information has been sent|processing at facility|departed from facility|arrived regional origin facility|in transit to next facility)\.?$/i;

const partsOf = (list: string) => list.split(',').map((part) => part.trim()).filter(Boolean);
/** The parts of a list that name its place: neither its postcode nor "ALL", which stands for an area not given, each once. */
const named = (parts: readonly string[]) => parts.filter((part) => part !== 'ALL' && !POSTCODE.test(part))
  .filter((part, index, kept) => part.toLowerCase() !== kept[index - 1]?.toLowerCase());

/** The town, state and country a list ends with, after the sender's street if it has one; undefined without a country. */
function originPlace(list: readonly string[]): string | undefined {
  const parts = named(list);
  const country = countryCode(parts.pop());
  if (!country) return undefined;
  const state = /^[A-Z]{2,3}$/.test(parts.at(-1) ?? '') ? parts.pop() : undefined;
  return [parts.at(-1), state, country].filter(Boolean).join(', ');
}

/** The area and country of a destination facility: "Example Area ES", "ALL UNITED KINGDOM", "FR"; undefined without a country in capitals. */
export function jetspeedFacility(name: string): { area: string; country: string; code: string } | undefined {
  const words = name.replace(/^ALL /, '').split(' ');
  for (const at of words.keys()) {
    const country = words.slice(at).join(' ');
    const code = country === country.toUpperCase() ? countryCode(country) : null;
    if (code) return { area: words.slice(0, at).join(' '), country, code };
  }
  return undefined;
}

// The airport a parcel lands at and the warehouse it goes to after its customs, by their country in one form or another.
const LANDING = /^(?:Shipment arrived at (\S.{0,60}) Airport|Arrive at Airport \[([^\]]{1,60})\]|(?:About to be sent to the|Arrived at) \[([^\]]{1,60})\] warehouse\b.*)$/i;

/**
 * The country a row says the parcel has come to, as a code. It is the destination: no parcel has been seen to land in
 * one country and go to a warehouse or a facility in another.
 */
export function jetspeedLanding(wording: string): string | undefined {
  return countryCode(LANDING.exec(wording)?.slice(1).find(Boolean)) ?? undefined;
}

/** A hub's place without its country's three letters: "Example Town CHN" is "Example Town, CN", and Hong Kong is itself. */
const chinaHub = (hub: string): string => (/^hong ?kong(?: CHN)?$/i.test(hub) ? 'Hong Kong' : hub.replace(/ CHN$/, ', CN'));

const row = (description: string, location: string | undefined, short?: boolean): JetspeedRow =>
  ({ description, ...(location ? { location } : {}), ...(location && short ? { short: true } : {}) });

// Each reads one form of row, or answers nothing for another.
const FORMS: readonly ((wording: string) => JetspeedRow | undefined)[] = [
  // "Example Town,EX,US,00000,Order information received by the carrier."
  (wording) => {
    const match = /^(.+),(Order information received by the carrier\.?)$/.exec(wording);
    const place = match && originPlace(partsOf(match[1]!));
    return place ? row(match[2]!, place) : undefined;
  },
  // "… in EX,US,00000,Example Town.", or "in,US,Example Town." without the state.
  (wording) => {
    const match = /^(Consignment received at the local warehouse) in(?: ([^,]+))?,([^,]+),(.+)\.$/.exec(wording);
    const place = match && originPlace([...partsOf(match[4]!), match[2] ?? '', match[3]!].filter(Boolean));
    return place ? row(`${match[1]}.`, place) : undefined;
  },
  // The other line's first rows open with the hub in brackets, a town before "CHN": "[Example Town CHN] The order information has been sent".
  (wording) => {
    const match = /^\[([^\]]{1,60})\]\s*((?:The order information has been sent|Consignment Received At Transit Point)\.?)$/i.exec(spelled(wording));
    return match ? row(match[2]!, chinaHub(match[1]!.trim())) : undefined;
  },
  // The origin's rows end with the town, after the sender's street if they have one, or with the state.
  (wording) => {
    const match = /^(Parcel (?:received at|departed) the processing facility|Parcel sorted and ready for international dispatch) (.+)\.$/.exec(wording)
      ?? /^(Origin processing completed) \[(.+)\]\.$/.exec(wording);
    return match ? row(`${match[1]}.`, partsOf(match[2]!).at(-1), true) : undefined;
  },
  (wording) => {
    const match = /^Shipment arrived at (\S.{0,60}) Airport$/.exec(wording);
    return match && countryCode(match[1]) ? row(wording, match[1]) : undefined;
  },
  (wording) => {
    const match = /^(Shipment arrived at the )(\S.{0,80})( destination processing facility\.)$/.exec(wording);
    const facility = match && jetspeedFacility(match[2]!);
    return facility ? row(match[1]! + [facility.area, facility.country].filter(Boolean).join(' ') + match[3]!,
      [facility.area, facility.country].filter(Boolean).join(', ')) : undefined;
  },
  // The facility's area follows, or "ALL", or nothing.
  (wording) => {
    const match = /^(Shipment information has been received for destination processing\.) (.*)\.$/.exec(wording);
    return match ? row(match[1]!, named([match[2]!.trim()])[0], true) : undefined;
  },
  // The town the delivery station serves or stands in, its postcode, then its area, or the postcode last.
  (wording) => {
    const match = /^(Parcel arrived at the local delivery station), serving (.+)\.$/.exec(wording)
      ?? /^(Arrived at the delivery station) (.+?)\.?$/.exec(wording);
    const parts = match ? partsOf(match[2]!) : [];
    return parts.some((part) => POSTCODE.test(part))
      ? row(match![1]! + (wording.endsWith('.') ? '.' : ''), named(parts).join(', ')) : undefined;
  },
  // The round's town, then its postcode with the area or "ALL" in one part, then the country:
  // "Out for delivery in Example Town,AA1 1AA ALL,UNITED KINGDOM".
  (wording) => {
    const match = /^(Out for delivery) in ([^,]{1,60}),(?:[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}|\d{4,6})(?: ([^,]{1,60}))?,([^,]{1,60}?)\.?$/i.exec(wording);
    return match && countryCode(match[4]) ? row(match[1]!, named([match[2]!, match[3] ?? '', match[4]!].filter(Boolean)).join(', ')) : undefined;
  },
  (wording) => {
    const match = /^(Shipment arrived at the local warehouse) ([^;\d]{1,60}) [A-Z]{0,2}\d[A-Z\d -]{1,8}(; inbound processing is in progress\.)$/i.exec(wording);
    return match ? row(match[1]! + match[3]!, match[2], true) : undefined;
  },
  (wording) => {
    const match = FACILITY.exec(wording);
    const parts = match ? named(partsOf(match[1]!)) : [];
    if (countryCode(parts.at(-1)) === 'US') parts.pop();
    const state = parts.pop();
    return match && usStateTimeZone(state) ? row(match[2]!, [parts.at(-1), state, 'US'].filter(Boolean).join(', ')) : undefined;
  },
];

/** A row's words without the place written into them, and that place; any other row whole, with the place its wording names. */
export function jetspeedRow(wording: string): JetspeedRow {
  for (const read of FORMS) {
    const found = read(wording);
    if (found) return found;
  }
  return row(wording, jetspeedPlace(wording));
}
