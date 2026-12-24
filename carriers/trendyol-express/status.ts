import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const STAGES = new Map<string, Stage>(statuses.entries.map(entry => [normalizeStatusWording(entry.wording), entry.stage as Stage]));
const CODES = new Map<string, Stage>(statuses.entries.flatMap(entry => entry.code ? [[entry.code, entry.stage as Stage] as const] : []));

export function trendyolStage(wording: string, code?: string): ClassifiedWording | null {
  const stage = (code ? CODES.get(code) : undefined) ?? STAGES.get(normalizeStatusWording(wording));
  if (stage) return { stage, source: 'carrier_map' };
  const classified = classifyWording(wording, 'in_transit');
  return classified.source === 'none' ? null : classified;
}

// The scan's detail in brackets follows its label.
const NOTE = /\s*\(.+\)$/;

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => (code ? CODES.get(code) : undefined) ?? STAGES.get(wording) ?? STAGES.get(wording.replace(NOTE, '')), gaps: [],
};
