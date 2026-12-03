/**
 * The status maps of iPlus tenants, apart from the reader so that browser code can load them without the transport.
 */
import { normalizeStatusWording, type CarrierStatusMap, type IntentionalStatusGap } from '../../core/status/statusMap.js';
import type { Stage } from '../../core/status/index.js';

/**
 * The progress bar's milestones after `Recibido`, which the status page's script names on every tenant:
 * `Recibido` is left to the scans' own wording, as a branch can receive the parcel too.
 */
const MILESTONES: readonly (readonly [string, Stage])[] = [
  ['Tránsito', 'in_transit'],
  ['Disponible', 'ready_for_pickup'],
  ['Entregado', 'delivered'],
];

/** A tenant's map, by whole wording: its own wordings over the progress bar's milestones. */
export function iplusStatusMap(own: readonly (readonly [string, Stage])[] = [], gaps: readonly IntentionalStatusGap[] = []): CarrierStatusMap {
  const stages = new Map([...MILESTONES, ...own].map(([wording, stage]) => [normalizeStatusWording(wording), stage]));
  return { stage: (code, wording) => code === null ? stages.get(normalizeStatusWording(wording)) : undefined, wholeWording: true, gaps };
}

/** The map of tenants whose scans have not been seen: the progress bar's milestones. */
export const IPLUS_STATUS_MAP = iplusStatusMap();
