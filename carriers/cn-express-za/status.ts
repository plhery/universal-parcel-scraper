import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const stages = new Map(statuses.entries.map(({ wording, stage }) => [normalizeStatusWording(wording), stage as Stage]));

/**
 * A scan's stage by its status, the part of its description before the detail, or by the whole wording of a scan that
 * has only a detail.
 */
export function cnExpressStage(wording: string): Stage | undefined {
  const normalized = normalizeStatusWording(wording);
  return stages.get(normalized) ?? stages.get(normalized.split(': ')[0]!);
}

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => cnExpressStage(wording), gaps: [] };
