import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** SkyNet France's French statuses, as `statuses.json` records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** A row's stage: its French status by the map, else the shared rules' reading of its English then French wording. */
export function skynetFrStage(french: string, english: string): ClassifiedWording | null {
  const mapped = CODES.get(french);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  for (const wording of [english, french]) {
    const worded = wording ? classifyWording(wording, 'in_transit') : null;
    if (worded && worded.source !== 'none') return worded;
  }
  return null;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code) : undefined),
  gaps: [],
};
