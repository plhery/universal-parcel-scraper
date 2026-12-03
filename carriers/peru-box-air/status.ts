import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

/** The motive codes (`codmot`) the tracking page's script names, as statuses.json records them. */
const CODES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map((entry) => [entry.code, entry.stage as Stage]));

/**
 * The six steps of the progress rail Powersys's tracking widget lights by a row's `ordmot`: warehouse,
 * shipment, transit, warehouse in Lima, route and delivery.
 */
const STEPS: ReadonlyMap<number, Stage> = new Map([
  [1, 'accepted'], [2, 'in_transit'], [3, 'in_transit'], [4, 'in_transit'], [5, 'out_for_delivery'], [6, 'delivered'],
]);

// The wordings the tracking page's script puts under its customs step: a declaration numbered, or its channel.
const CUSTOMS = /\bADUANA\b|\bCANAL (?:VERDE|NARANJA|ROJO)\b|\bNUMERAD[OA]\b/i;

/** A row's stage: its motive code, else Powersys's customs wording, else the shared wording rules, else its step. */
export function peruBoxAirStage(code: string | undefined, step: number | undefined, wording: string): ClassifiedWording | null {
  const coded = code ? CODES.get(code) : undefined;
  if (coded) return { stage: coded, source: 'carrier_map' };
  if (CUSTOMS.test(wording)) return { stage: 'customs', source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  if (worded.source !== 'none') return worded;
  const stepped = step === undefined ? undefined : STEPS.get(step);
  return stepped ? { stage: stepped, source: 'carrier_map' } : null;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : undefined) ?? (CUSTOMS.test(wording) ? 'customs' : undefined),
  gaps: [],
};
