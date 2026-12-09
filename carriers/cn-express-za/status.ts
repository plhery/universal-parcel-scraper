import type { Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const stages = new Map(statuses.entries.map(({ wording, stage }) => [normalizeStatusWording(wording), stage as Stage]));

// Detail-only rows that name the hub or the linehaul's two depots.
const HUB_ROWS: readonly (readonly [RegExp, Stage])[] = [
  [/^your parcel is currently at our sorting hub in [^.]{1,60} and will depart to the delivery destination on the next available linehaul\.?$/, 'in_transit'],
  [/^your parcel is currently in transit between our [^.]{1,60} and [^.]{1,60} depots\.?$/, 'in_transit'],
];

/**
 * A scan's stage by its status, the part of its description before the detail, or by the whole wording of a scan that
 * has only a detail.
 */
export function cnExpressStage(wording: string): Stage | undefined {
  const normalized = normalizeStatusWording(wording);
  return stages.get(normalized) ?? stages.get(normalized.split(': ')[0]!) ?? HUB_ROWS.find(([pattern]) => pattern.test(normalized))?.[1];
}

export const statusMap: CarrierStatusMap = { stage: (_code, wording) => cnExpressStage(wording), gaps: [] };
