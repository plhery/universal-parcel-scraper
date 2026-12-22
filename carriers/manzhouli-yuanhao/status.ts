/**
 * Yuanhao's rows are its own, in Chinese and Russian, from Guangzhou over the border to Moscow, and CSE's
 * (КСЭ) around them, which registers the parcel in China and delivers it in Russia. CSE's rows carry its event name, then the
 * event's details: they are read by CSE's own map. Yuanhao's wordings are in `statuses.json`, without the
 * kilometres left to the border; another row goes through the shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { cseMappedStage } from '../cse-russia/status.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage: string }
const ENTRIES: readonly Entry[] = statuses.entries;
const MAP: ReadonlyMap<string, Stage> = new Map(ENTRIES.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

// "距离口岸1500KM до границы 1500 км": how far the truck is from the border.
const TO_BORDER = /^距离口岸\s*\d+\s*km\b/i;
// "Доставка успешно выполнена, Иванов (23.05.2025 14:22:30)": who took the parcel, then CSE's clock again.
const HANDED_OVER = /^Доставка успешно выполнена[\s,]*([^()]*?)\s*(?:\(\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}:\d{2}\))?$/u;

/** CSE's event name at the start of a row, before the details the forwarder joins to it. */
function cseRowStage(description: string): Stage | undefined {
  const words = description.split(' ');
  for (let end = words.length; end > 0; end--) {
    const stage = cseMappedStage(words.slice(0, end).join(' ').replace(/,$/, ''));
    if (stage) return stage;
  }
  return undefined;
}

function mappedStage(description: string): Stage | undefined {
  if (HANDED_OVER.test(description)) return 'delivered';
  if (TO_BORDER.test(description)) return 'in_transit';
  return MAP.get(normalizeStatusWording(description)) ?? cseRowStage(description);
}

/** Whether CSE wrote the row, not Yuanhao. */
export const cseRow = (description: string): boolean => HANDED_OVER.test(description)
  || !MAP.has(normalizeStatusWording(description)) && cseRowStage(description) !== undefined;

/** Who took the parcel, as the delivery's row names them, or nothing. */
export function yuanhaoSigner(description: string): string | undefined {
  const name = HANDED_OVER.exec(description)?.[1]?.trim();
  return name && /\p{L}/u.test(name) ? name : undefined;
}

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => mappedStage(wording), gaps: [] };

/** A row's stage: Yuanhao's map, CSE's, else the shared wording rules, else none. */
export function yuanhaoStage(description: string): ClassifiedWording | null {
  const stage = mappedStage(description);
  if (stage) return { stage, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}
