/**
 * Easytrack's scan codes. Each scan carries a situation code (`codeSitu`) and a justification code
 * (`codeJust`) of the French road-freight vocabulary, which the page shows as `LIV / CFM`; the adapter
 * keeps them as `LIV/CFM`. A code statuses.json records stages the scan: a whole code first, for the
 * `SOL` solutions whose justification says how the shipment ended, then its situation. Other scans are
 * staged by their wording.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/** A scan's code as the adapter keeps it: the situation, then the justification after a slash when there is one. */
export const zieglerCode = (situation: string, justification: string): string => (justification ? `${situation}/${justification}` : situation);

/** The stage statuses.json gives a scan's code, by the whole code, else by its situation. */
export function zieglerCodeStage(code: string | null): Stage | undefined {
  if (!code) return undefined;
  return CODES.get(code) ?? CODES.get(code.split('/')[0]!);
}

/** A scan's stage: its code, else the shared wording rules, else none. */
export function zieglerStage(code: string | null, wording: string): ClassifiedWording | null {
  const coded = zieglerCodeStage(code);
  if (coded) return { stage: coded, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = { stage: (code) => zieglerCodeStage(code), gaps: [] };
