import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// CHAMP's trackers name each event by a fixed English status beside its sentence:
// "Departed", then "Part shipment of 393 pieces … departed from … on flight …".
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries.map(entry => [entry.code, entry.stage as Stage]));

export const champStage = (status: string): Stage | undefined => STAGES.get(status);

/** What an event's status says for the waybill's history. */
export function champMove(status: string): { stage?: Stage; kind?: 'booking' | 'departure' } {
  const stage = champStage(status);
  const kind = /^Book(?:ed|ing)\b/.test(status) ? 'booking' : status.startsWith('Departed') ? 'departure' : undefined;
  return { ...(stage ? { stage } : {}), ...(kind ? { kind } : {}) };
}

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? champStage(code) : undefined),
  gaps: [],
};
