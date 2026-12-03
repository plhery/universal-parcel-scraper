import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** Beartrack's shipment status codes, as its status table names and describes them. */
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));
const NAMES: ReadonlyMap<string, string> = new Map(statuses.entries.map((entry) => [entry.code, entry.wording]));

/** The stage Beartrack's status table gives a code. */
export const beartrackCodeStage = (code: string): Stage | undefined => STAGES.get(code);

/** The name Beartrack's status table gives a code, for an event that comes without words. */
export const beartrackCodeName = (code: string): string | undefined => NAMES.get(code);

/** An event's stage: its code's, else the shared rules on its words, else none. */
export function beartrackStage(code: string | undefined, wording: string): ClassifiedWording | null {
  const mapped = code ? STAGES.get(code) : undefined;
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = { stage: (code) => (code ? STAGES.get(code) : undefined), gaps: [] };
