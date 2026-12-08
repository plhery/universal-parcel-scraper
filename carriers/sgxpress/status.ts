import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The scans of SGXpress's rows and its Chinese couriers', as `statuses.json` records them, the more telling first. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** The scan a row's sentence, without its bracketed names, is built around: the first of the map's codes it holds. */
export function sgxpressCode(wording: string): string | undefined {
  for (const code of CODES.keys()) if (wording.includes(code)) return code;
  return undefined;
}

/** A row's stage: its scan's stage by the map first, else the shared rules' reading of its sentence, else nothing. */
export function sgxpressStage(code: string | undefined, wording: string): ClassifiedWording | null {
  const mapped = code ? CODES.get(code) : undefined;
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source !== 'none' ? worded : null;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODES.get(code) : undefined),
  gaps: [],
};
