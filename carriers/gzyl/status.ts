import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };
import { hualeiScanText } from './text.js';

const WORDINGS = new Map<string, Stage>(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** Wordings GZYL writes a town after, leaving the row's own place empty. */
export const PLACED_WORDINGS: readonly string[] = ['Arrival sorting, distribution center', 'Leaving the sorting center', 'Package is on the way',
  'Arrive at the mail processing center', 'Arrival Mail Processing Center', 'Out for Delivery', 'Delivered'];
const PLACED = PLACED_WORDINGS.map((wording) => `${normalizeStatusWording(wording)} `);
// A town, with the region it can name beside it, in brackets or after a comma or a slash: a letter or the
// question mark GZYL writes for one it lost, then letters, digits, spaces, dots, apostrophes and hyphens, but
// not a phrase such as "to the neighbour" or "successfully" that goes on the wording.
const TOWN = /^(?!(?:to|at|in|on|by|with|from|for|and|the|back|again|successfully|today|tomorrow)\b)[\p{L}?][\p{L}\p{N} .,'?()/-]*$/iu;
// What came of the delivery, written where the town goes: "Out for Delivery failed", "Delivered - Left with
// neighbour", "Delivery failed [Incorrect address]". Whole words, since Failsworth and Cancello are towns.
const OUTCOME = /\b(?:fail(?:s|ed|ure)?|exceptions?|attempt(?:s|ed)?|unsuccessful(?:ly)?|undeliver(?:ed|able)|refus(?:ed|al)|reject(?:ed|ion)|cancell?ed|delayed|damaged|incorrect|wrong|not|nobody|no one|left (?:with|at|in|on|by)|signed|address|recipient|receiver|consignee|neighbou?r)\b/i;
/** Whether the text in a town's place says what came of the delivery. */
export const saysOutcome = (text: string): boolean => OUTCOME.test(text);
/** Whether the text after a wording is the town the row is at. */
export const namesTown = (text: string): boolean => TOWN.test(text) && !saysOutcome(text);
// The city some rows name after the wording, in brackets: "[Los Angeles]", or in China Post's
// full-width ones without a space: "【广州市】".
const PLACE_TAIL = /(?: \[[^\]]+\]|【[^【】]+】)$/u;

/**
 * The stage GZYL's map gives a row, by its `normalizeStatusWording` wording.
 * A row's kind code, when it has one, groups many wordings and decides nothing.
 * A placed wording that still carries its town, with or without a postcode
 * before it, as a provider relays it, and a wording with its city in brackets,
 * read as the wording alone.
 */
export function gzylStage(_code: string | null, wording: string): Stage | undefined {
  const prefix = PLACED.find((placed) => wording.startsWith(placed) && namesTown(hualeiScanText(wording.slice(placed.length))));
  return WORDINGS.get(wording) ?? (prefix ? WORDINGS.get(prefix.trimEnd()) : undefined) ?? WORDINGS.get(wording.replace(PLACE_TAIL, (city) => saysOutcome(city) ? city : ''));
}

export const statusMap: CarrierStatusMap = { stage: gzylStage, gaps: [] };
