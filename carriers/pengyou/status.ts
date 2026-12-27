import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { namesTown, saysOutcome } from '../gzyl/status.js';
import statuses from './statuses.json' with { type: 'json' };

// Typed, since the list can be empty.
export const ENTRIES: readonly { readonly wording: string; readonly stage: string }[] = statuses.entries;
const WORDINGS = new Map<string, Stage>(ENTRIES.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

// The place Pengyou writes after a row's wording, in brackets: "[Shenzhen City]", "【Hong Kong】".
const PLACE_TAIL = / ?(?:\[[^\]]+\]|【[^】]+】)$/;
// The last-mile delivery, with the town after it, unbracketed, and its two-letter state or province when
// it gives one: "Delivered Sample Town CA".
const DELIVERED_AT = 'delivered ';

/**
 * The stage Pengyou's map gives a row, by its `normalizeStatusWording` wording,
 * read without the place in brackets after it, or the town after a delivery. A row's kind code, when it has
 * one, groups many wordings and decides nothing.
 */
export function pengyouStage(_code: string | null, wording: string): Stage | undefined {
  if (/^delivered (?:back )?to (?:the )?(?:sender|shipper)\b/.test(wording)) return 'returned';
  return WORDINGS.get(wording) ?? WORDINGS.get(wording.replace(PLACE_TAIL, (city) => saysOutcome(city) ? city : ''))
    ?? (wording.startsWith(DELIVERED_AT) && namesTown(wording.slice(DELIVERED_AT.length)) ? 'delivered' : undefined);
}

export const statusMap: CarrierStatusMap = { stage: pengyouStage, gaps: [] };
