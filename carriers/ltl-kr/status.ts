import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The status codes LTL's tracker gives the Korean courier's scans, beside the courier's Korean
 * wording. `at_pickup` is the courier collecting the parcel from LTL in Korea: a hand-over, not the
 * parcel's first acceptance, which was at LTL's warehouse in China.
 */
const CODES: ReadonlyMap<string, Stage> = new Map([
  ['at_pickup', 'in_transit'],
  ['in_transit', 'in_transit'],
]);

/** The stage LTL's code gives a scan, if the map knows it. */
export function ltlKrMappedStage(code: string): Stage | undefined {
  return CODES.get(code.trim().toLowerCase());
}

/**
 * A scan's stage: its code by the map, else the code's English words by the shared rules
 * (`out_for_delivery`, `delivered`), else its wording by them, else nothing.
 */
export function ltlKrStage(code: string, wording: string): ClassifiedWording | null {
  const mapped = code ? ltlKrMappedStage(code) : undefined;
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  for (const words of [code.replace(/_/g, ' '), wording]) {
    const worded = words.trim() ? classifyWording(words, 'in_transit') : null;
    if (worded && worded.source !== 'none') return worded;
  }
  return null;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? ltlKrMappedStage(code) : undefined),
  gaps: [],
};
