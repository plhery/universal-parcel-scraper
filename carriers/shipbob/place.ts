import { countryCode, usStateTimeZone, usZipState } from '../../core/time/index.js';

const COUNTRY = /(?:^|[\s,]+)(?:US|USA|United States)$/i;
const ZIP = /(?:^|[\s,]+)(\d{5})(?:-\d{4})?$/;
/** A town and its state's letters, after a street and suite where ShipBob writes its own warehouse's address. */
const TOWN = /^(?:.*,)?\s*([^,]*\p{L}[^,]*?)[\s,]+([A-Z]{2})$/u;
/** A town alone, as GOFO writes one: "Palm Coast", not its hub's code "IND.H". */
const BARE_TOWN = /^(?=.*\p{Ll})[\p{L} '’-]+$/u;

export interface ShipbobPlace {
  /** The place, an American one as "Town, ST, US". */
  text: string;
  /** The letters of an American place's state. */
  state?: string;
  /** Whether the place says that it is American, or that it is not; undefined where it says neither, as a town alone. */
  american?: boolean;
}

/**
 * A scan's place. The last-mile carriers write an American one each their own way: "BOISE, ID, 00000,
 * USA, United States", "Palm Coast FL US 00000", "Vernon, CA, United States", a ZIP code alone. The ZIP
 * code is left out. Other places stay as they are written, and so does one whose letters without a ZIP
 * code or "US" may be a country's: "Berlin, DE".
 */
export function shipbobPlace(raw: string): ShipbobPlace {
  let rest = raw.trim();
  let american = false;
  let zip = '';
  for (;;) {
    const country = COUNTRY.exec(rest);
    const code = country ? null : ZIP.exec(rest);
    if (!country && !code) break;
    if (country) american = true;
    else zip ||= code![1]!;
    rest = rest.slice(0, (country ?? code)!.index).trim();
  }
  const [, town, state] = TOWN.exec(rest) ?? [];
  if (town && usStateTimeZone(state) && (american || zip || !countryCode(state))) return { text: `${town}, ${state}, US`, state: state!, american: true };
  if (rest) return american ? { text: `${rest}, US`, american } : { text: raw.trim(), ...(rest.includes(',') ? { american } : {}) };
  const zipState = usZipState(zip);
  if (zipState) return { text: `${zipState}, US`, state: zipState, ...(american ? { american } : {}) };
  return american ? { text: 'US', american } : { text: raw.trim() };
}

/**
 * The places of one history. A town a scan names alone is written as another scan of the parcel writes
 * it, with its state, else as American when every other place is; a ZIP code alone is its state then.
 */
export function shipbobPlaces(raw: readonly string[]): ShipbobPlace[] {
  const places = raw.map(shipbobPlace);
  const said = places.filter(({ american }) => american !== undefined);
  const allAmerican = said.length > 0 && said.every(({ american }) => american);
  const whole = new Map(said.filter(({ state }) => state).map((place) => [place.text.slice(0, place.text.indexOf(',')).toLowerCase(), place]));
  return places.map((place) => {
    if (place.american !== undefined || !place.text) return place;
    if (place.state) return allAmerican ? { ...place, american: true } : { text: '' };
    if (!BARE_TOWN.test(place.text)) return place;
    return whole.get(place.text.toLowerCase()) ?? (allAmerican ? { text: `${place.text}, US`, american: true } : place);
  });
}
