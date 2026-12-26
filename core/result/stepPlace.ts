import { countryCode } from '../time/zones.js';

// A step's words that stand where a scan's place belongs, most of them a delivering carrier's in China Post's rows: "customs",
// "Shipment Received in Depot", "The shipment has been processed in the parcel center of or", cut by the column.
const STEP = new RegExp('^(?:(?:import |export )?customs|(?:(?:import |export )?customs |import |export )(?:clearance|declaration|inspection)(?: (?:in progress|started|completed|finished))?'
  + '|shipment (?:data processed|received in depot)|collected from airport terminal|delivered at the consignee|in transit'
  + '|(?:the|your) (?:shipment|parcel|package|item) (?:(?:has|have|is|was|will) |(?:arrived|left|departed)\\b).*)[.!]?$', 'i');
// The same words around a country's Chinese name: "Arrived 澳大利亚 Import declaration in progress".
const AROUND_COUNTRY = /^(?:(?:arrived|departed)(?: (?:in|at|from))? )?(\p{Script=Han}{2,12}) (\p{Script=Latin}[\p{Script=Latin} ]*[.!]?)$/iu;

let chineseNames: ReadonlyMap<string, string> | undefined;
/** The code of a country by its Chinese name, whose map is built when one is first read. */
function chineseCountry(name: string): string | undefined {
  if (!chineseNames) {
    const names = new Intl.DisplayNames(['zh-Hans'], { type: 'region' });
    const codes = Array.from({ length: 26 * 26 }, (_, index) => String.fromCharCode(65 + Math.floor(index / 26), 65 + (index % 26)));
    chineseNames = new Map(codes.filter((code) => countryCode(code) === code && !/^(?:EU|EZ|UN|X.)$/.test(code)).map((code) => [names.of(code) ?? code, code]));
  }
  return chineseNames.get(name);
}

/** A step told where a scan's place belongs: its words, and the country among them by its code. */
export interface StepInPlace { step: string; country?: string }

/** The step a scan's place tells instead of a place, or undefined for a place: a depot's name with such a word in it is one. */
export function stepInPlace(location: string): StepInPlace | undefined {
  const text = location.replace(/\s+/g, ' ').trim();
  if (STEP.test(text)) return { step: text };
  const [, name = '', step = ''] = AROUND_COUNTRY.exec(text) ?? [];
  const country = STEP.test(step) ? chineseCountry(name) : undefined;
  return country ? { step, country } : undefined;
}

let englishNames: Intl.DisplayNames | undefined;
/** The country a step in a place's stead names, in English, or undefined when it names none. */
export function countryOfStep({ country }: StepInPlace): string | undefined {
  return country && (englishNames ??= new Intl.DisplayNames(['en'], { type: 'region' })).of(country);
}
