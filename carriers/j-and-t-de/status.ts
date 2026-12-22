import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { jAndTDeEnglish } from './language.js';
import statuses from './statuses.json' with { type: 'json' };

/** A wording as the map keys it: normalized, without the delivery type the delivered scan names or a closing full stop. */
const key = (wording: string) => normalizeStatusWording(wording).replace(/\s*the delivery type is .*$/u, '').replace(/[\s.。]+$/u, '');

/**
 * The adapter reads the tracker's English sentences. Those seen in replies are
 * mapped; other wording falls to the shared rules.
 */
const WORDINGS = new Map<string, Stage>(statuses.entries.filter((entry) => entry.language === 'en')
  .map((entry) => [key(entry.wording), entry.stage as Stage]));

/** The stage the map gives a scan's wording, in English or as the adapter words it for a reader of another language. */
export function jAndTDeMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(key(jAndTDeEnglish(wording) ?? wording));
}

/** A scan's stage: its wording in the map, else the shared wording rules, else nothing. */
export function jAndTDeStage(wording: string): ClassifiedWording | null {
  const mapped = jAndTDeMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

const RETURN_START = key('Returns have begun');

/** Whether a scan turns the parcel back to its sender; "The shipment has been returned" ends that way. */
export const jAndTDeStartsReturn = (wording: string): boolean => key(jAndTDeEnglish(wording) ?? wording) === RETURN_START;

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => jAndTDeMappedStage(wording),
  gaps: [],
};
