/**
 * TCE Courier's statuses. Each event names the TMS's status with its code, `Comanda Introdusa (101)`, and describes it
 * in English. The public sample showed the order entered; other events are staged by the shared rules on the English
 * description.
 */
import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

const CODES: ReadonlyMap<string, Stage> = new Map([
  // Comanda Introdusa: the order was entered, and is validated once the sender prints the labels.
  ['101', 'registered'],
]);

/** The stage TCE's map gives a status code, or undefined for a code it does not list. */
export const tceMappedStage = (code: string | null): Stage | undefined => (code ? CODES.get(code) : undefined);

/** An event's stage: its code, else the shared rules on its English description; null when nothing reads it. */
export function tceStage(code: string | null, _status: string, description: string): ClassifiedWording | null {
  const mapped = tceMappedStage(code);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  if (!description) return null;
  const worded = classifyWording(description, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => tceMappedStage(code),
  gaps: [],
};
