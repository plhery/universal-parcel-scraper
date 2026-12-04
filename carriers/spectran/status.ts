import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

// The tracker's three status codes, with the page's chip wording for each.
const CODED: ReadonlyMap<string, { stage?: Stage; wording: string }> = new Map(statuses.entries
  .map((entry) => [entry.code, { stage: (entry as { stage?: string }).stage as Stage | undefined, wording: entry.wording }]));

export const spectranStage = (code: string): Stage | undefined => CODED.get(code)?.stage;
export const spectranStatusText = (code: string): string | undefined => CODED.get(code)?.wording;

export const statusMap: CarrierStatusMap = {
  stage: (code) => (code ? CODED.get(code)?.stage : undefined),
  gaps: [{ code: 'no_pod', note: 'The page says only that no proof of delivery is on file and asks to call for the status: delivery is not confirmed and nothing says where the freight is.' }],
};
