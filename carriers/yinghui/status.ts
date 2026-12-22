/**
 * Yinghui's rows are its staff's words for each step of a sea freight line, and its delivery
 * partner's scans in Chinese. A row that names a port, a position at sea or a date is listed in
 * `statuses.json` with an ellipsis in their place, as `在…装船`; a text the map does not know goes
 * through the shared wording rules.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { kingtransWording } from './contacts.js';
import statuses from './statuses.json' with { type: 'json' };

// The forms a row with a place, a position or a date is listed under, with the ellipsis standing for it.
const FORMS: readonly [RegExp, string][] = [
  [/^在\S.*?(装船|卸船|靠泊|交货地抵达|提空箱)$/u, '在…$1'],
  [/^目前位于\S.*$/u, '目前位于…'],
  [/^预计\S.*$/u, '预计…'],
  [/^\d{1,2}\.\d{1,2}\s*(装柜|已开船)(?:\s.*)?$/u, '…$1…'],
  [/^尝试(\S+?)投递\s*[—-]+.*$/u, '尝试$1投递——…'],
];

/** The form a text is listed under: its words with the place, position or date as an ellipsis, else the text. */
export function yinghuiForm(wording: string): string {
  for (const [pattern, form] of FORMS) if (pattern.test(wording)) return wording.replace(pattern, form);
  return wording;
}

const TEMPLATES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

const mapped = (wording: string): Stage | undefined => TEMPLATES.get(normalizeStatusWording(yinghuiForm(wording)));

// A row can end with a courier's or a recipient's name and phone, which its form leaves out.
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => mapped(wording) ?? mapped(kingtransWording(wording)), gaps: [] };

/** A row's stage, by its form in `statuses.json`, else by the shared wording rules, or none. */
export function yinghuiStage(description: string): ClassifiedWording | null {
  const stage = mapped(description);
  if (stage) return { stage, source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}
