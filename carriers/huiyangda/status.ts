import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { textFromHtml } from '../../core/transport/text.js';
import { CTTYEX_NOT_FOUND, cttyexMappedStage } from '../cttyex/status.js';
import { linhanScan, linhanWords } from '../linhan/scan.js';

// The tracker can write the destination's town in lower case, which the system's reader does not take for a place:
// "Arrive <town>, at the sorting and distribution center", "<town>, package is on the way", and
// "<town>, <postcode>, Delivered". The map reads such a row by the system's wording after the
// town; the town recorded as "…" reads the same.
const ARRIVE_TOWN = /^(arrive) [^,]{1,80}, (at .+)$/u;
const TOWN_FIRST = /^[\p{L}\p{M} .'’()…-]{1,80},(?: ?,)* ?(\S.*)$/u;

/** A row's `normalizeStatusWording` wording without the town the tracker left at its start. */
function withoutTown(wording: string): string {
  return ARRIVE_TOWN.test(wording) ? wording.replace(ARRIVE_TOWN, '$1 $2') : wording.replace(TOWN_FIRST, '$1');
}

/**
 * The stage a row's wording or the summary's status gets: Huiyangda's tracker is CTTYEX's system, which shows no
 * codes, so CTTYEX's map reads it, whole or after the town the tracker left at its start.
 */
export function huiyangdaMappedStage(wording: string): Stage | undefined {
  const key = normalizeStatusWording(wording);
  return cttyexMappedStage(key) ?? cttyexMappedStage(withoutTown(key));
}

// The town at the start of a row or after "Arrive", with the postcode written before it.
const LOWER_TOWN = /^((?:arrive )?(?:\d{4,6} )?)(\p{Ll}[\p{L}\p{M} .'’()-]{1,79})(?=,)/iu;
// Words of a scan, which no town's name holds.
const SCAN_WORDS = /\b(?:package|parcel|shipment|item|order|goods|flight|customs|carrier|delivery)\b/i;
// The words a town's name keeps small: "Palma de Mallorca".
const SMALL = new Set(['a', 'al', 'am', 'an', 'da', 'de', 'dei', 'del', 'della', 'der', 'des', 'di', 'do', 'dos', 'du', 'e', 'el', 'en', 'i', 'im',
  'la', 'las', 'le', 'les', 'lo', 'los', 'sur', 'und', 'upon', 'van', 'von', 'y']);

/** A town in capitals and small letters, which the tracker wrote in small ones alone. */
const capitalized = (town: string): string => town.replace(/(?<![\p{L}\p{M}])[\p{L}\p{M}]+/gu, (word, index: number) =>
  (index && SMALL.has(word) ? word : `${word[0]!.toUpperCase()}${word.slice(1)}`));

/**
 * A row's wording and place. A town in lower case is the place too, when what follows it is one of the system's own
 * wordings; any other text before a comma stays in the words.
 */
export function huiyangdaScan(content: string): { description: string; location: string } {
  const scan = linhanScan(content);
  if (scan.location) return scan;
  const written = textFromHtml(content, 300);
  const town = LOWER_TOWN.exec(written)?.[2];
  if (!town || town !== town.toLowerCase() || SCAN_WORDS.test(town)) return scan;
  const placed = linhanScan(written.replace(LOWER_TOWN, (_all, before: string, name: string) => `${before}${capitalized(name)}`));
  return placed.location && cttyexMappedStage(normalizeStatusWording(linhanWords(placed.description))) ? placed : scan;
}

/** A scan's stage: the map, else the shared wording rules, else nothing. */
export function huiyangdaStage(wording: string): ClassifiedWording | null {
  const mapped = huiyangdaMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The system's status for a number it does not know, in Chinese and in English. */
export const HUIYANGDA_NOT_FOUND = CTTYEX_NOT_FOUND;

/** What the map says about one scan or summary, by its wording: the tracker shows no codes. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : huiyangdaMappedStage(wording)),
  gaps: HUIYANGDA_NOT_FOUND.map((wording) => ({ wording: normalizeStatusWording(wording),
    note: 'The tracker\'s status for a number it does not know, which the adapter reads as not found; never a scan.' })),
};
