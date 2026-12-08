import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The state names Depo's tracker gives a parcel, in lower case. `registrovaná` is a parcel the
 * sender's shop has registered with Depo, before it hands the parcel over.
 */
const WORDS: ReadonlyMap<string, Stage> = new Map([
  ['registrovaná', 'registered'],
]);

/** The stage Depo's own words give a state, or undefined for other words. */
export function depoMappedStage(wording: string): Stage | undefined {
  return WORDS.get(wording.normalize('NFC').toLocaleLowerCase('sk').trim().split(/\s+/).join(' '));
}

/** A state's stage: Depo's own words, else the shared wording rules, else nothing. */
export function depoStage(wording: string): ClassifiedWording | null {
  const mapped = depoMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => depoMappedStage(wording),
  gaps: [],
};
