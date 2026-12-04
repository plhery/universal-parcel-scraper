import { classifyWording, type ClassifiedWording } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * Fits Cargo's own map. No Fits Cargo reply has been seen, so it holds no wording: the shared
 * wording rules stage the rows' notes.
 */
export const FITS_CARGO_MAP: CarrierStatusMap = { stage: () => undefined, gaps: [] };

/** A note's stage by the shared wording rules, else nothing. */
export function fitsCargoStage(wording: string): ClassifiedWording | null {
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}
