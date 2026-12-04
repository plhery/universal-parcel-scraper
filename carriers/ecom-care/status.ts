import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The journey's stage codes the tracking page draws, and its status codes.
const CODED: ReadonlyMap<string, { stage?: Stage; wording: string }> = new Map(statuses.entries
  .map((entry) => [entry.code, { stage: (entry as { stage?: string }).stage as Stage | undefined, wording: entry.wording }]));

export const ecomCareStage = (code: string): Stage | undefined => CODED.get(code)?.stage;
export const ecomCareStageText = (code: string): string | undefined => CODED.get(code)?.wording;

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODED.get(code)?.stage : undefined),
  gaps: [{ code: 'cancelled', note: 'A cancelled order: the page stops refreshing and shows no delivery estimate, but says nothing about where the cargo is.' }],
};
