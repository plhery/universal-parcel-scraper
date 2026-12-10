import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * The milestone names of e-Cargo's tenant of the Logitude tracker that the shared rules do not
 * read. A milestone's code is the tenant's milestone id, so its name decides.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map(([
  // The shipment's record, before e-Cargo has the goods, as in Orian's tenant of the same tracker.
  ['Created', 'registered'],
] as const).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));

/** The stage the map gives a wording. */
export function eCargoMappedStage(_code: string | null, wording: string): Stage | undefined {
  return WORDINGS.get(normalizeStatusWording(wording));
}

/**
 * A milestone's or an event's stage: one of its wordings in the map, else the shared rules on
 * its first wording, else nothing.
 */
export function eCargoStage(code: string | null, ...wordings: string[]): ClassifiedWording | null {
  for (const wording of wordings) {
    const mapped = eCargoMappedStage(code, wording);
    if (mapped) return { stage: mapped, source: 'carrier_map' };
  }
  const first = wordings.find(Boolean);
  if (!first) return null;
  const worded = classifyWording(first, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: eCargoMappedStage,
  wholeWording: true,
  gaps: [],
};
