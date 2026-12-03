import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** ShipEzee's event codes, as its tracking page's script names and stages them. */
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.stage)
  .map((entry) => [entry.code, entry.stage as Stage]));
const NAMES: ReadonlyMap<string, string> = new Map(statuses.entries.map((entry) => [entry.wording, entry.code]));

/** The code of a correction, which moves nothing. */
const CORRECTED = '110';

/**
 * An event's numeric code: the page gives the number, or the code's name when the event has no number
 * (the script's CODEMAP); an unknown name has none.
 */
export function shipezeeCode(value: string): string | undefined {
  if (/^\d{1,4}$/.test(value)) return String(Number(value));
  return NAMES.get(value);
}

/** The stage ShipEzee gives an event code. */
export const shipezeeCodeStage = (code: string): Stage | undefined => STAGES.get(code);

/** An event's stage: its code's, else the shared rules on its words, else none. */
export function shipezeeStage(code: string | undefined, wording: string): ClassifiedWording | null {
  if (code === CORRECTED) return null;
  const mapped = code ? STAGES.get(code) : undefined;
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? STAGES.get(code) : undefined),
  gaps: [{ code: CORRECTED, note: "A correction of the shipment's details: it moves nothing, and the parcel keeps the stage it had." }],
};
