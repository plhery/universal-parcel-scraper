import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';

/**
 * TransNatur's wording, in `normalizeStatusWording` form: the steps its
 * history lists in capitals. Only wording seen on the tracker is mapped; other
 * wording falls to the shared rules.
 */
const WORDINGS: ReadonlyMap<string, Stage> = new Map<string, Stage>([
  ['picked up', 'accepted'],
  // The office's file and the pickup it books. The history can file them after the pickup, which the shared result reads as no step back.
  ['file opened', 'registered'],
  ['scheduled for pick up', 'registered'],
  ['transnatur terminal arrival', 'in_transit'],
  ['transnatur terminal departure', 'in_transit'],
  // The delivering agent's terminal, abroad.
  ["agent's terminal arrival", 'in_transit'],
  ["agent's terminal departure", 'in_transit'],
  // A delivery booked, not a van on its round.
  ['scheduled for delivery', 'in_transit'],
]);

/** The stage TransNatur's own wording gives a step, its apostrophe straight or curly. */
export function transnaturMappedStage(wording: string): Stage | undefined {
  return WORDINGS.get(normalizeStatusWording(wording).replaceAll('\u2019', "'"));
}

/** A step's stage: TransNatur's wording, else the shared rules, else nothing. */
export function transnaturStage(wording: string): ClassifiedWording | null {
  const mapped = transnaturMappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  // The tracker gives no codes.
  stage: (code, wording) => (code ? undefined : transnaturMappedStage(wording)),
  gaps: [],
};
