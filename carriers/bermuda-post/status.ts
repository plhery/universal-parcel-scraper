import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { laPosteBurkinaFasoEventStage } from '../la-poste-burkina-faso/status.js';

/**
 * The tracker prints the UPU IPS system's English event names with their leg, for Bermuda's scans
 * and for those the posting country reported, as La Poste Burkina Faso's IPS page does. Its map
 * reads them without the leg.
 */
export function bermudaPostEventStage(name: string): Stage | undefined {
  return laPosteBurkinaFasoEventStage(name);
}

/** A scan's stage from its event name, else the shared wording rules, else nothing, which keeps it visible for review. */
export function bermudaPostStage(name: string): ClassifiedWording | null {
  const mapped = bermudaPostEventStage(name);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(name, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** The scans carry no code; the event name sets the stage. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : bermudaPostEventStage(wording)),
  gaps: [],
};
