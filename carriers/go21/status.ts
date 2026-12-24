import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The sentences of GO21's milestones. The page shows no codes.
const STAGES = new Map<string, Stage>(statuses.entries.map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
// "Delivery attempt was unsuccessful due to …", with the reason.
const ATTEMPT = /^delivery attempt was unsuccessful\b/i;
// "Shipment was successfully delivered to …", with who took it.
const DELIVERED = /^shipment was successfully delivered\b/i;

/** The stage GO21's map gives a milestone's sentence; one it does not list has none. */
export function go21MappedStage(wording: string): Stage | undefined {
  const text = wording.trim();
  if (ATTEMPT.test(text)) return 'failed_attempt';
  if (DELIVERED.test(text)) return 'delivered';
  return STAGES.get(normalizeStatusWording(text));
}

/** A milestone's stage: its sentence in the map, else the shared wording rules, else nothing. */
export function go21Stage(wording: string): ClassifiedWording | null {
  const mapped = go21MappedStage(wording);
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (_code, wording) => go21MappedStage(wording),
  gaps: [],
};
