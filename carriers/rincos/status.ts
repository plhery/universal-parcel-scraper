import { classifyWording, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const WORDINGS: ReadonlyMap<string, Stage> = new Map(statuses.entries.map(entry => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The mapped stage of a scan's wording, read without the remark shown in brackets after it. */
function mapped(wording: string): Stage | undefined {
  const whole = normalizeStatusWording(wording);
  return WORDINGS.get(whole) ?? WORDINGS.get(whole.replace(/ \(.*\)$/, ''));
}

export function rincosStage(wording: string): ClassifiedWording | null {
  const stage = mapped(wording);
  if (stage) return { stage, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => code ? undefined : mapped(wording),
  gaps: [],
};
