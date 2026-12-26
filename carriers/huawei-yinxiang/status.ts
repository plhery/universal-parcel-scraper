import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { TYPED_DAY } from '../../core/status/forecast.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { kingtransWording } from '../yinghui/contacts.js';
import statuses from './statuses.json' with { type: 'json' };

// The day and time of a flight as the line's staff type them, in Chinese ("3月4日 08:05", "3.4", "3/4") and in English ("Mar.04", "March 4th").
const ZH_DAY = new RegExp(String.raw`(?<![\d./-])${TYPED_DAY}(?![\d./-])(?: \d{1,2}:\d{2})?`, 'g');
const EN_DAY = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]{0,6}[ .?]{1,2}\d{1,2}(?:st|nd|rd|th)?(?: \d{1,2}:\d{2})?(?![\d:])/g;

/**
 * A row's key: its `normalizeStatusWording` wording with the flight's days and times, and the airports its legs name,
 * read as ellipses: "货物已抵 … 中转，换乘二程，预计 … 起飞，续飞 …；漏接自动改配 Arrived … transit, …".
 */
const rowKey = (wording: string): string => normalizeStatusWording(wording)
  .replace(EN_DAY, '…')
  .replace(ZH_DAY, '…')
  .replace(/(?<=(?:飞往|已抵|续飞|en route to|arrived|continuing to|to) )[a-z]{3}\b/g, '…');

interface Entry { readonly wording: string; readonly stage?: string; readonly note?: string }
const ENTRIES: readonly Entry[] = statuses.entries;

/** The rows the line words in Chinese and English, which carry no code, as `statuses.json` records them. */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(ENTRIES.filter((entry) => entry.stage)
  .map((entry) => [rowKey(entry.wording), entry.stage as Stage]));
// Rows recorded without a stage, such as a flight's estimated departure: notices that move nothing.
const NOTICES: ReadonlyMap<string, string> = new Map(ENTRIES.filter((entry) => !entry.stage)
  .map((entry) => [rowKey(entry.wording), entry.note!]));

// A row can end with a courier's or a recipient's name and phone, which its key leaves out.
const read = <T>(map: ReadonlyMap<string, T>, wording: string): T | undefined =>
  map.get(rowKey(wording)) ?? map.get(rowKey(kingtransWording(wording)));

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : read(WORDINGS, wording)),
  gaps: [],
  gapNote: (code, wording) => (code ? undefined : read(NOTICES, wording)),
};

/** A row's stage: the map, else the shared wording rules, else nothing; a notice has none. */
export function huaweiYinxiangStage(description: string): ClassifiedWording | null {
  const mapped = read(WORDINGS, description);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (read(NOTICES, description)) return null;
  const worded = classifyWording(description, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}
