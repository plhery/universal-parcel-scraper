import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

interface Entry { readonly wording: string; readonly stage?: string }

/** The labels of WTO's own steps and of China Post's scans it relays, as recorded in `statuses.json`. */
const STAGES: ReadonlyMap<string, Stage> = new Map((statuses.entries as readonly Entry[])
  .filter((entry) => entry.stage).map((entry) => [entry.wording, entry.stage as Stage]));

/**
 * A row's label: its wording before the first ASCII comma, which leads to the postman or a locker,
 * without the places it brackets, as "到达【杭州中心】" reads "到达".
 */
export function wtoLabel(wording: string): string {
  return wording.split(',')[0]!.replace(/【[^】]*】/g, '').replace(/\s+/g, '');
}

/** The stage the map gives a row, if it knows its label. */
export function wtoMappedStage(wording: string): Stage | undefined {
  return STAGES.get(wtoLabel(wording));
}

/** A row's stage: the map, else the shared wording rules, else nothing. */
export function wtoStage(wording: string): ClassifiedWording | null {
  const mapped = wtoMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

/** What the map says about one row, by its wording; the rows carry no code. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? undefined : wtoMappedStage(wording)),
  gaps: [],
};
